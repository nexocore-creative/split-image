(function () {
  'use strict';
  const MAX_TILES = 400;
  const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
  const $ = (id) => document.getElementById(id);
  const radio = (name) => document.querySelector(`input[name="${name}"]:checked`).value;
  const setRadio = (name, value) => { document.querySelector(`input[name="${name}"][value="${value}"]`).checked = true; };
  const overlay = $('overlay');

  let image = null;      // ImageBitmap
  let sourceType = '';
  let W = 0, H = 0;
  let xs = [], ys = [];  // inner cut positions in image pixels
  let tiles = [];        // { points, box, row, col }
  let selected = new Set(); // indexes of picked tiles; empty means download all
  let custom = new Map(); // index -> user-typed file name (no extension)
  let tooMany = false;
  let busy = false;
  let loadId = 0;
  let zoom = 1;          // 1 = the whole image fits the preview
  let panX = 0, panY = 0; // top-left of the image inside the preview
  const viewport = $('viewport');

  const int = (id, min, max) => {
    const v = Math.round(Number($(id).value));
    return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : min;
  };

  /* ---------- loading ---------- */

  async function load(file) {
    if (!file || busy) return;
    const id = ++loadId;
    $('loadError').hidden = true;
    let bitmap;
    try {
      bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch (e) {
      if (id !== loadId) return;
      $('loadError').textContent = 'That file could not be opened as an image in this browser.';
      $('loadError').hidden = false;
      $('loadError').closest('section').hidden = false;
      return;
    }
    if (id !== loadId) return;
    if (image) image.close();
    image = bitmap;
    W = bitmap.width;
    H = bitmap.height;
    sourceType = file.type;
    const base = clean((file.name || 'image').replace(/\.[^.]*$/, '')) || 'image';
    $('base').value = base;
    $('zipName').value = `${base}_split`;
    $('pxw').value = Math.ceil(W / 3);
    $('pxh').value = Math.ceil(H / 3);

    // Keep as much detail as browsers handle comfortably, so zooming stays sharp.
    const scale = Math.min(1, 8192 / Math.max(W, H), Math.sqrt(24e6 / (W * H)));
    const canvas = $('preview');
    canvas.width = Math.max(1, Math.round(W * scale));
    canvas.height = Math.max(1, Math.round(H * scale));
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    overlay.setAttribute('viewBox', `0 0 ${W} ${H}`);

    $('intro').hidden = true;
    $('editor').hidden = false;
    $('meta').textContent = `${file.name || 'Pasted image'} · ${W} × ${H} px`;
    fit();
    rebuild(true);
  }

  /* ---------- zoom and move ---------- */

  const isExpanded = () => document.body.classList.contains('expanded');

  // Screen pixels per image pixel when the whole image is visible.
  function fitScale() {
    return Math.min(1, Math.max(50, viewport.clientWidth) / W, Math.max(50, viewport.clientHeight) / H);
  }

  // Allows up to 800% of actual size, and always at least 8x the fitted view.
  const maxZoom = () => Math.max(8, 8 / fitScale());

  // Sizes the preview area to suit the image and the window.
  function sizeViewport() {
    if (isExpanded()) return;
    const available = Math.max(320, (innerHeight || 800) - 150);
    const natural = H * Math.min(1, (viewport.clientWidth || W) / W);
    viewport.style.height = `${Math.min(available, Math.max(360, natural))}px`;
  }

  // Places the image, always leaving part of it within reach.
  function layout() {
    const scale = fitScale() * zoom;
    const w = W * scale, h = H * scale;
    const keepX = Math.min(60, w), keepY = Math.min(60, h);
    panX = Math.min(viewport.clientWidth - keepX, Math.max(keepX - w, panX));
    panY = Math.min(viewport.clientHeight - keepY, Math.max(keepY - h, panY));
    Object.assign($('frame').style, { left: `${panX}px`, top: `${panY}px`, width: `${w}px`, height: `${h}px` });
    $('frame').classList.toggle('sharp', scale >= 3);
    $('zoomLevel').textContent = `${Math.round(scale * 100)}%`;
    $('zoomOut').disabled = zoom <= 0.5;
    $('zoomIn').disabled = zoom >= maxZoom() - 0.001;
  }

  // Shows the whole image, centred.
  function fit() {
    sizeViewport();
    zoom = 1;
    const scale = fitScale();
    panX = (viewport.clientWidth - W * scale) / 2;
    panY = (viewport.clientHeight - H * scale) / 2;
    layout();
  }

  function move(dx, dy) {
    panX += dx;
    panY += dy;
    layout();
  }

  // Zooms while keeping the point at (clientX, clientY) still; defaults to the centre.
  function setZoom(value, clientX, clientY) {
    if (!image || busy) return;
    const view = viewport.getBoundingClientRect();
    const x = clientX === undefined ? viewport.clientWidth / 2 : clientX - view.left - viewport.clientLeft;
    const y = clientY === undefined ? viewport.clientHeight / 2 : clientY - view.top - viewport.clientTop;
    const next = Math.min(maxZoom(), Math.max(0.5, value));
    const ratio = next / zoom;
    zoom = next;
    panX = x - (x - panX) * ratio;
    panY = y - (y - panY) * ratio;
    layout();
    drawOverlay();
  }

  $('zoomIn').onclick = () => setZoom(zoom * 1.5);
  $('zoomOut').onclick = () => setZoom(zoom / 1.5);
  $('zoomFit').onclick = () => { fit(); drawOverlay(); };

  // Fills the window with the image workspace.
  function setExpanded(on) {
    document.body.classList.toggle('expanded', on);
    document.querySelector('.stage').classList.toggle('expanded', on);
    $('expand').textContent = on ? 'Close' : 'Expand';
    $('expand').setAttribute('aria-pressed', on);
    if (!image) return;
    fit();
    drawOverlay();
  }
  $('expand').onclick = () => setExpanded(!isExpanded());
  addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isExpanded()) setExpanded(false);
  });

  // The mouse wheel (or a trackpad) zooms toward the pointer.
  viewport.addEventListener('wheel', (e) => {
    e.preventDefault();
    const pixels = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
    const speed = e.ctrlKey ? 0.006 : 0.0018; // trackpad pinches send small ctrl+wheel steps
    setZoom(zoom * Math.exp(-Math.max(-100, Math.min(100, pixels)) * speed), e.clientX, e.clientY);
  }, { passive: false });

  viewport.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || !image) return;
    const arrows = { ArrowLeft: [40, 0], ArrowRight: [-40, 0], ArrowUp: [0, 40], ArrowDown: [0, -40] };
    if (e.key === '+' || e.key === '=') setZoom(zoom * 1.5);
    else if (e.key === '-') setZoom(zoom / 1.5);
    else if (e.key === '0') { fit(); drawOverlay(); }
    else if (e.target === viewport && arrows[e.key]) move(...arrows[e.key]);
    else return;
    e.preventDefault();
  });

  /* ---------- geometry ---------- */

  function cuts(axis) {
    const size = axis === 'x' ? W : H;
    const mode = radio('mode');
    if ((mode === 'v' && axis === 'y') || (mode === 'h' && axis === 'x')) return [];
    const out = [];
    if (radio('by') === 'count') {
      const n = int(axis === 'x' ? 'cols' : 'rows', 1, Math.min(100, size));
      for (let i = 1; i < n; i++) out.push(Math.round((i * size) / n));
    } else {
      const step = int(axis === 'x' ? 'pxw' : 'pxh', 1, size);
      for (let p = step; p < size && out.length <= MAX_TILES; p += step) out.push(p);
    }
    return out;
  }

  // Sutherland–Hodgman clip against f(point) >= 0
  function clip(poly, f) {
    const out = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      const fa = f(a), fb = f(b);
      if (fa >= 0) out.push(a);
      if ((fa >= 0) !== (fb >= 0)) {
        const t = fa / (fa - fb);
        out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
      }
    }
    return out;
  }

  function area(poly) {
    let s = 0;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      s += a[0] * b[1] - b[0] * a[1];
    }
    return Math.abs(s) / 2;
  }

  function makeTile(points, row, col) {
    const px = points.map((p) => p[0]), py = points.map((p) => p[1]);
    const x = Math.max(0, Math.floor(Math.min(...px) + 1e-6));
    const y = Math.max(0, Math.floor(Math.min(...py) + 1e-6));
    const w = Math.min(W, Math.ceil(Math.max(...px) - 1e-6)) - x;
    const h = Math.min(H, Math.ceil(Math.max(...py) - 1e-6)) - y;
    return { points, box: { x, y, w: Math.max(1, w), h: Math.max(1, h) }, row, col };
  }

  function buildTiles() {
    const rect = [[0, 0], [W, 0], [W, H], [0, H]];
    const result = [];
    if (radio('mode') !== 'diag') {
      const ex = [0, ...xs, W], ey = [0, ...ys, H];
      tooMany = (ex.length - 1) * (ey.length - 1) > MAX_TILES;
      if (tooMany) return [];
      for (let r = 0; r < ey.length - 1; r++) {
        for (let c = 0; c < ex.length - 1; c++) {
          const x0 = ex[c], x1 = ex[c + 1], y0 = ey[r], y1 = ey[r + 1];
          result.push(makeTile([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], r + 1, c + 1));
        }
      }
      return result;
    }
    tooMany = false;
    const n = int('strips', 2, 20);
    const dir = $('dir').value;
    // Each family maps a point to 0..1 across the image, constant along its cut lines.
    const falling = (p) => (p[0] / W - p[1] / H + 1) / 2;
    const rising = (p) => (p[0] / W + p[1] / H) / 2;
    const band = (poly, f, i) => clip(clip(poly, (p) => f(p) - i / n), (p) => (i + 1) / n - f(p));
    const first = dir === 'up' ? rising : falling;
    for (let i = 0; i < n; i++) {
      const a = band(rect, first, i);
      for (let j = 0; j < (dir === 'both' ? n : 1); j++) {
        const poly = dir === 'both' ? band(a, rising, j) : a;
        if (poly.length >= 3 && area(poly) > 1) result.push(makeTile(poly, i + 1, j + 1));
      }
    }
    // Reading order: top to bottom, then left to right.
    const centre = (t) => [t.box.x + t.box.w / 2, t.box.y + t.box.h / 2];
    return result.sort((a, b) => centre(a)[1] - centre(b)[1] || centre(a)[0] - centre(b)[0]);
  }

  /* ---------- naming ---------- */

  function clean(name) {
    return name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/^[. ]+|[. ]+$/g, '').slice(0, 150);
  }

  function format() {
    const diag = radio('mode') === 'diag';
    let type = $('format').value;
    if (type === 'auto') type = EXT[sourceType] ? sourceType : 'image/png';
    if (diag && type === 'image/jpeg') type = 'image/png'; // needs transparency
    return type;
  }

  // Final file names for every tile, unique, so a name never depends on what is selected.
  function fileNames() {
    const pattern = $('pattern').value || '{name}_{n}';
    const base = $('base').value || 'image';
    const start = int('start', 0, 999999);
    const digits = int('digits', 1, 6);
    const pad = (v) => String(v).padStart(digits, '0');
    const ext = EXT[format()];
    const used = new Set();
    return tiles.map((t, i) => {
      const n = start + ($('reverse').checked ? tiles.length - 1 - i : i);
      const values = { name: base, n: pad(n), row: String(t.row), col: String(t.col) };
      const raw = custom.get(i) ?? pattern.replace(/\{(name|n|row|col)\}/g, (_, k) => values[k]);
      const stem = clean(raw) || `tile_${pad(n)}`;
      let name = `${stem}.${ext}`;
      for (let k = 2; used.has(name.toLowerCase()); k++) name = `${stem}-${k}.${ext}`;
      used.add(name.toLowerCase());
      return name;
    });
  }

  /* ---------- drawing ---------- */

  const svg = (tag, attrs) => {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const k in attrs) el.setAttribute(k, attrs[k]);
    return el;
  };

  // Screen pixels -> image pixels
  const unit = () => W / (overlay.getBoundingClientRect().width || W);

  function drawOverlay() {
    overlay.textContent = '';
    const u = unit();
    const labels = [];
    tiles.forEach((t, i) => {
      const points = t.points.map((p) => p.join(',')).join(' ');
      const poly = svg('polygon', { points, class: 'tile', 'data-i': i });
      poly.setAttribute('tabindex', '0');
      poly.setAttribute('role', 'checkbox');
      overlay.append(poly);
      const small = Math.min(t.box.w, t.box.h) / u;
      if (small >= 22) {
        const cx = t.points.reduce((s, p) => s + p[0], 0) / t.points.length;
        const cy = t.points.reduce((s, p) => s + p[1], 0) / t.points.length;
        const text = svg('text', { x: cx, y: cy, 'data-label': i, 'font-size': Math.min(18, small / 2.2) * u, 'stroke-width': 3 * u });
        labels.push(text);
      }
    });
    tiles.forEach((t) => {
      const points = t.points.map((p) => p.join(',')).join(' ');
      overlay.append(svg('polygon', { points, class: 'cut' }), svg('polygon', { points, class: 'cut2' }));
    });
    overlay.append(...labels);
    if (radio('mode') !== 'diag' && !tooMany) {
      [['x', xs], ['y', ys]].forEach(([axis, list]) => list.forEach((v, i) => {
        const attrs = axis === 'x' ? { x1: v, x2: v, y1: 0, y2: H } : { x1: 0, x2: W, y1: v, y2: v };
        overlay.append(svg('line', {
          ...attrs, class: `hit ${axis}`, tabindex: '0', 'data-axis': axis, 'data-i': i,
          role: 'slider', 'aria-label': `${axis === 'x' ? 'Vertical' : 'Horizontal'} line ${i + 1}`, 'aria-valuenow': v,
        }));
      }));
    }
    refreshSelection();
  }

  function buildList() {
    const list = $('fileList');
    list.textContent = '';
    tiles.forEach((t, i) => {
      const li = document.createElement('li');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.dataset.i = i;
      box.setAttribute('aria-label', `Include tile ${i + 1}`);
      const name = document.createElement('input');
      name.type = 'text';
      name.dataset.i = i;
      name.spellcheck = false;
      name.setAttribute('aria-label', `File name for tile ${i + 1}`);
      const info = document.createElement('span');
      info.textContent = `.${EXT[format()]} · ${t.box.w}×${t.box.h}`;
      li.append(box, name, info);
      list.append(li);
    });
    refreshNames();
    refreshSelection();
  }

  function refreshNames() {
    const names = fileNames();
    $('fileList').querySelectorAll('input[type=text]').forEach((el) => {
      if (el !== document.activeElement) el.value = names[el.dataset.i].replace(/\.[^.]+$/, '');
    });
    refreshSummary(names);
  }

  // The tiles to download: the picked ones, or every tile when none is picked.
  function chosenTiles() {
    return tiles.map((_, i) => i).filter((i) => !selected.size || selected.has(i));
  }

  function refreshSelection() {
    const skipped = (i) => selected.size > 0 && !selected.has(i);
    overlay.querySelectorAll('.tile').forEach((el) => {
      const on = selected.has(+el.dataset.i);
      el.classList.toggle('on', on);
      el.classList.toggle('off', skipped(+el.dataset.i));
      if (el.hasAttribute('role')) {
        el.setAttribute('aria-checked', on);
        el.setAttribute('aria-label', `Tile ${+el.dataset.i + 1}`);
      }
    });
    // Labels show the number that {n} will produce.
    const start = int('start', 0, 999999);
    overlay.querySelectorAll('text').forEach((el) => {
      const i = +el.dataset.label;
      el.textContent = start + ($('reverse').checked ? tiles.length - 1 - i : i);
      el.classList.toggle('off', skipped(i));
    });
    $('fileList').querySelectorAll('input[type=checkbox]').forEach((el) => { el.checked = selected.has(+el.dataset.i); });
    refreshSummary();
  }

  function refreshSummary(names = fileNames()) {
    const chosen = chosenTiles();
    const summary = $('summary');
    if (tooMany) summary.textContent = `That makes more than ${MAX_TILES} tiles. Use fewer or larger pieces.`;
    else if (!selected.size) summary.textContent = `Nothing selected, so all ${tiles.length} tiles will download.`;
    else summary.textContent = `${chosen.length} of ${tiles.length} selected · first file: ${names[chosen[0]]}`;
    if (busy) return;
    $('go').disabled = !chosen.length;
    const which = selected.size ? 'selected' : 'all';
    $('go').textContent = chosen.length > 1 ? `Download ${which} ${chosen.length} tiles (ZIP)`
      : selected.size ? 'Download selected tile' : 'Download image';
  }

  // reset: recompute line positions from the settings and clear selection
  function rebuild(reset) {
    if (!image) return;
    const mode = radio('mode');
    const diag = mode === 'diag';
    $('straight').hidden = diag;
    $('diagonal').hidden = !diag;
    document.querySelectorAll('[data-axis][data-by]').forEach((el) => {
      const axisUsed = mode === 'grid' || (mode === 'v' && el.dataset.axis === 'x') || (mode === 'h' && el.dataset.axis === 'y');
      el.hidden = !axisUsed || el.dataset.by !== radio('by');
    });
    if (reset) {
      xs = cuts('x');
      ys = cuts('y');
      selected = new Set();
      custom = new Map();
    }
    const type = format();
    $('qualityField').hidden = type === 'image/png';
    const jpg = $('format').querySelector('option[value="image/jpeg"]');
    jpg.disabled = diag;
    tiles = buildTiles();
    $('tip').textContent = `Scroll to zoom, drag to move. Click tiles to select them (Shift + drag for several).${diag ? '' : ' Drag a cut line to adjust it.'}`;
    drawOverlay();
    buildList();
  }

  /* ---------- interaction ---------- */

  function moveLine(axis, i, value) {
    const list = axis === 'x' ? xs : ys;
    const size = axis === 'x' ? W : H;
    const min = (list[i - 1] ?? 0) + 1;
    const max = (list[i + 1] ?? size) - 1;
    list[i] = Math.round(Math.min(max, Math.max(min, value)));
    tiles = buildTiles();
    drawOverlay();
    buildList();
  }

  const pointers = new Map(); // active pointers, for dragging and pinching
  let drag = null;

  function toggle(i, on) {
    if (on) selected.add(i); else selected.delete(i);
  }

  const spread = () => {
    const [a, b] = [...pointers.values()];
    return { distance: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  };

  viewport.addEventListener('pointerdown', (e) => {
    if (!image || (e.button !== 0 && e.button !== 1)) return;
    e.preventDefault();
    viewport.focus({ preventScroll: true });
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    viewport.setPointerCapture(e.pointerId);
    if (pointers.size === 2) {
      drag = { pinch: spread() };
      return;
    }
    const t = e.target;
    const tile = e.button === 0 && t.classList.contains('tile') ? +t.dataset.i : null;
    if (e.button === 0 && t.classList.contains('hit')) {
      drag = { axis: t.dataset.axis, i: +t.dataset.i };
    } else if (e.shiftKey && tile !== null) {
      drag = { paint: !selected.has(tile) };
      toggle(tile, drag.paint);
      refreshSelection();
    } else {
      // A press that stays put is a click; once it travels it moves the image.
      drag = { tile, fromX: e.clientX, fromY: e.clientY, moved: false };
    }
  });

  viewport.addEventListener('pointermove', (e) => {
    const last = pointers.get(e.pointerId);
    if (!last || !drag) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (drag.pinch) {
      if (pointers.size < 2) return;
      const now = spread();
      move(now.x - drag.pinch.x, now.y - drag.pinch.y);
      if (drag.pinch.distance) setZoom(zoom * (now.distance / drag.pinch.distance), now.x, now.y);
      drag.pinch = now;
    } else if (drag.axis) {
      const r = overlay.getBoundingClientRect();
      const v = drag.axis === 'x' ? ((e.clientX - r.left) / r.width) * W : ((e.clientY - r.top) / r.height) * H;
      moveLine(drag.axis, drag.i, v);
    } else if (drag.paint !== undefined) {
      const el = document.elementFromPoint(e.clientX, e.clientY);
      if (el && el.classList.contains('tile')) {
        toggle(+el.dataset.i, drag.paint);
        refreshSelection();
      }
    } else {
      if (!drag.moved) {
        if (Math.hypot(e.clientX - drag.fromX, e.clientY - drag.fromY) < 5) return;
        drag.moved = true;
        viewport.classList.add('panning');
        move(e.clientX - drag.fromX, e.clientY - drag.fromY);
      } else {
        move(e.clientX - last.x, e.clientY - last.y);
      }
    }
  });

  function release(e) {
    if (!pointers.delete(e.pointerId)) return;
    if (e.type === 'pointerup' && drag && drag.moved === false && drag.tile !== null && !busy) {
      toggle(drag.tile, !selected.has(drag.tile));
      refreshSelection();
    }
    drag = null; // lifting one finger of a pinch ends the gesture
    viewport.classList.remove('panning');
  }
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) viewport.addEventListener(type, release);

  overlay.addEventListener('keydown', (e) => {
    const t = e.target;
    if (t.classList.contains('hit')) {
      const axis = t.dataset.axis, i = +t.dataset.i;
      const dir = { x: { ArrowLeft: -1, ArrowRight: 1 }, y: { ArrowUp: -1, ArrowDown: 1 } }[axis][e.key];
      if (!dir) return;
      e.preventDefault();
      moveLine(axis, i, (axis === 'x' ? xs : ys)[i] + dir * (e.shiftKey ? 10 : 1));
      overlay.querySelector(`.hit[data-axis="${axis}"][data-i="${i}"]`).focus();
    } else if (t.classList.contains('tile') && (e.key === ' ' || e.key === 'Enter')) {
      e.preventDefault();
      toggle(+t.dataset.i, !selected.has(+t.dataset.i));
      refreshSelection();
    }
  });

  $('fileList').addEventListener('input', (e) => {
    const i = +e.target.dataset.i;
    if (e.target.type === 'checkbox') {
      toggle(i, e.target.checked);
      refreshSelection();
    } else {
      if (e.target.value) custom.set(i, e.target.value); else custom.delete(i);
      refreshSummary();
    }
  });
  $('fileList').addEventListener('focusout', () => setTimeout(refreshNames));

  $('all').onclick = () => { selected = new Set(tiles.map((_, i) => i)); refreshSelection(); };
  $('none').onclick = () => { selected.clear(); refreshSelection(); };
  $('invert').onclick = () => { selected = new Set(tiles.map((_, i) => i).filter((i) => !selected.has(i))); refreshSelection(); };
  $('reset').onclick = () => rebuild(true);

  // Settings that change the cut
  ['cols', 'rows', 'pxw', 'pxh', 'strips', 'dir'].forEach((id) => $(id).addEventListener('input', () => rebuild(true)));
  document.querySelectorAll('input[name=mode],input[name=by]').forEach((el) => el.addEventListener('change', () => rebuild(true)));

  // Settings that only change names or encoding
  ['base', 'pattern', 'start', 'digits', 'reverse'].forEach((id) => $(id).addEventListener('input', () => {
    refreshNames();
    refreshSelection();
  }));
  $('format').addEventListener('change', () => rebuild(false));
  $('quality').addEventListener('input', () => { $('qualityOut').textContent = $('quality').value; });

  document.querySelectorAll('[data-preset]').forEach((b) => {
    b.onclick = () => {
      const [mode, a, c] = b.dataset.preset.split(',');
      setRadio('mode', mode);
      setRadio('by', 'count');
      $('cols').value = a;
      $('rows').value = c || (mode === 'grid' ? a : 1);
      rebuild(true);
    };
  });

  document.querySelectorAll('[data-token]').forEach((b) => {
    b.onclick = () => {
      const el = $('pattern');
      el.setRangeText(b.dataset.token, el.selectionStart, el.selectionEnd, 'end');
      el.focus();
      el.dispatchEvent(new Event('input'));
    };
  });

  /* ---------- export ---------- */

  function renderTile(t, type, quality) {
    const { x, y, w, h } = t.box;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (type === 'image/jpeg') {
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, w, h);
    }
    if (radio('mode') === 'diag') {
      ctx.beginPath();
      t.points.forEach((p, i) => ctx[i ? 'lineTo' : 'moveTo'](p[0] - x, p[1] - y));
      ctx.closePath();
      ctx.clip();
    }
    ctx.drawImage(image, x, y, w, h, 0, 0, w, h);
    return new Promise((resolve, reject) => canvas.toBlob((blob) => {
      if (blob && blob.type === type) resolve(blob);
      else reject(new Error(`This browser could not save ${EXT[type].toUpperCase()} tiles. Try PNG.`));
    }, type, quality));
  }

  function save(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }

  $('panel').addEventListener('submit', async (e) => {
    e.preventDefault();
    // Enter in a text field submits the form; ignore it unless the button was used.
    if (busy || e.submitter !== $('go')) return;
    const chosen = chosenTiles();
    if (!chosen.length) return;
    const names = fileNames();
    const type = format();
    const quality = Number($('quality').value) / 100;
    const zipName = `${clean($('zipName').value) || 'split'}.zip`;
    const controls = [...document.querySelectorAll('#editor input, #editor select, #editor button')].filter((el) => !el.disabled);
    busy = true;
    controls.forEach((el) => { el.disabled = true; });
    overlay.style.pointerEvents = 'none';
    let error = '';
    try {
      if (chosen.length === 1) {
        save(await renderTile(tiles[chosen[0]], type, quality), names[chosen[0]]);
      } else {
        const files = [];
        for (const [k, i] of chosen.entries()) {
          $('go').textContent = `Splitting ${k + 1} of ${chosen.length}…`;
          const blob = await renderTile(tiles[i], type, quality);
          files.push({ name: names[i], data: new Uint8Array(await blob.arrayBuffer()) });
        }
        save(window.makeZip(files), zipName);
      }
    } catch (err) {
      error = err.message || 'Something went wrong while splitting.';
    }
    busy = false;
    controls.forEach((el) => { el.disabled = false; });
    overlay.style.pointerEvents = '';
    refreshSummary();
    if (error) $('summary').textContent = error;
  });

  /* ---------- input sources ---------- */

  $('file').addEventListener('change', (e) => { load(e.target.files[0]); e.target.value = ''; });
  $('another').onclick = () => $('file').click();
  addEventListener('paste', (e) => {
    const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith('image/'));
    if (item) { e.preventDefault(); load(item.getAsFile()); }
  });
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    document.body.classList.add('dragging');
  });
  addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('dragging'); });
  addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    document.body.classList.remove('dragging');
    load(e.dataTransfer.files[0]);
  });
  addEventListener('resize', () => {
    if (!image) return;
    if (zoom === 1) fit(); else { sizeViewport(); layout(); }
    drawOverlay();
  });
})();
