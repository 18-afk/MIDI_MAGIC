// Editor de notas (piano roll) en canvas: mover, alargar, crear y borrar notas.
import { noteName, chordName, mod } from './theory.js';

const KEYW = 46, RULER = 22, CHORDS = 24;
const BLACK = [1, 3, 6, 8, 10];

export class PianoRoll {
  constructor(el, api) {
    this.el = el; this.api = api;
    this.cv = document.createElement('canvas'); this.cv.className = 'rollcv'; el.appendChild(this.cv);
    this.g = this.cv.getContext('2d');
    this.ppb = 48; this.rowH = 13; this.x0 = 0; this.top = 72; // top = nota más alta visible
    this.mode = 'nav'; this.grid = 0.5; this.sel = new Set(); this.playhead = null;
    this.pointers = new Map();
    new ResizeObserver(() => this.resize()).observe(el);
    this.cv.addEventListener('pointerdown', e => this.down(e));
    this.cv.addEventListener('pointermove', e => this.move(e));
    this.cv.addEventListener('pointerup', e => this.up(e));
    this.cv.addEventListener('pointercancel', e => this.up(e));
    this.cv.addEventListener('wheel', e => this.wheel(e), { passive: false });
    this.cv.addEventListener('dblclick', e => this.dbl(e));
    this.resize();
  }
  resize() {
    const r = this.el.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    this.w = Math.max(100, r.width); this.h = Math.max(100, r.height);
    this.cv.width = this.w * dpr; this.cv.height = this.h * dpr; this.cv.style.width = this.w + 'px'; this.cv.style.height = this.h + 'px';
    this.g.setTransform(dpr, 0, 0, dpr, 0, 0); this.draw();
  }
  get song() { return this.api.getSong(); }
  get track() { return this.api.getTrack(); }
  bx(beat) { return KEYW + (beat - this.x0) * this.ppb; }
  xb(x) { return (x - KEYW) / this.ppb + this.x0; }
  py(p) { return RULER + CHORDS + (this.top - p) * this.rowH; }
  yp(y) { return this.top - Math.floor((y - RULER - CHORDS) / this.rowH); }
  snap(b) { return Math.round(b / this.grid) * this.grid; }
  zoomX(f, cx = this.w / 2) { const b = this.xb(cx); this.ppb = Math.max(8, Math.min(240, this.ppb * f)); this.x0 = Math.max(0, b - (cx - KEYW) / this.ppb); this.draw(); }
  zoomY(f) { const mid = this.top - (this.h - RULER - CHORDS) / this.rowH / 2; this.rowH = Math.max(7, Math.min(28, this.rowH * f)); this.top = Math.round(mid + (this.h - RULER - CHORDS) / this.rowH / 2); this.clampY(); this.draw(); }
  clampY() { const vis = (this.h - RULER - CHORDS) / this.rowH; this.top = Math.max(Math.ceil(21 + vis), Math.min(108, this.top)); }
  focusNotes() {
    const ns = this.track?.notes?.length ? this.track.notes : this.song.tracks.flatMap(t => t.inst === 'drums' ? [] : t.notes);
    if (!ns.length) return this.draw();
    const ps = ns.map(n => n.p).sort((a, b) => a - b), mid = ps[Math.floor(ps.length / 2)];
    const vis = (this.h - RULER - CHORDS) / this.rowH; this.top = Math.round(mid + vis / 2); this.clampY();
    this.x0 = Math.max(0, Math.floor(Math.min(...ns.map(n => n.t))) - 1); this.draw();
  }
  follow(beat) { const vis = (this.w - KEYW) / this.ppb; if (beat < this.x0 || beat > this.x0 + vis * 0.85) { this.x0 = Math.max(0, beat - vis * 0.1); } }

  hit(x, y) {
    const t = this.track; if (!t) return null;
    const p = this.yp(y), b = this.xb(x);
    for (let i = t.notes.length - 1; i >= 0; i--) {
      const n = t.notes[i]; if (n.p !== p) continue;
      if (b >= n.t && b <= n.t + n.d) { const edge = this.bx(n.t + n.d) - x < Math.min(10, n.d * this.ppb * 0.35); return { n, edge }; }
    }
    return null;
  }
  down(e) {
    this.cv.setPointerCapture(e.pointerId);
    this.pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
    if (this.pointers.size === 2) { const [a, b] = [...this.pointers.values()]; this.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), ppb: this.ppb, cx: (a.x + b.x) / 2 }; this.drag = null; return; }
    const x = e.offsetX, y = e.offsetY;
    if (y < RULER) { this.drag = { kind: 'seek' }; this.api.onSeek?.(Math.max(0, this.snap(this.xb(x)))); return; }
    if (y < RULER + CHORDS && x > KEYW) { this.api.onChordClick?.(Math.max(0, Math.floor(this.xb(x)))); return; }
    if (x < KEYW) { const p = this.yp(y); this.api.onPreview?.(p); this.drag = { kind: 'keys', last: p }; return; }
    const h = this.hit(x, y), t = this.track;
    if (h && t && !t.locked) {
      if (!this.sel.has(h.n)) { if (!e.shiftKey) this.sel.clear(); this.sel.add(h.n); }
      this.drag = { kind: h.edge ? 'resize' : 'move', sx: x, sy: y, orig: [...this.sel].map(n => ({ n, t: n.t, d: n.d, p: n.p })), moved: false };
      if (!h.edge) this.api.onPreview?.(h.n.p);
      this.draw(); return;
    }
    if (this.mode === 'edit' && t && !t.locked) {
      const b = Math.max(0, Math.floor(this.xb(x) / this.grid) * this.grid), p = this.yp(y);
      const n = { t: b, d: this.grid, p, v: 90 }; t.notes.push(n); this.sel.clear(); this.sel.add(n);
      this.api.onPreview?.(p);
      this.drag = { kind: 'resize', sx: x, sy: y, orig: [{ n, t: n.t, d: n.d, p }], moved: true, created: true };
      this.draw(); return;
    }
    this.sel.clear();
    this.drag = { kind: 'pan', sx: x, sy: y, x0: this.x0, top: this.top, moved: false };
    this.draw();
  }
  move(e) {
    if (!this.pointers.has(e.pointerId)) return;
    this.pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
    if (this.pinch && this.pointers.size === 2) { const [a, b] = [...this.pointers.values()]; const d = Math.hypot(a.x - b.x, a.y - b.y); const f = d / this.pinch.d; const bc = this.xb(this.pinch.cx); this.ppb = Math.max(8, Math.min(240, this.pinch.ppb * f)); this.x0 = Math.max(0, bc - (this.pinch.cx - KEYW) / this.ppb); this.draw(); return; }
    const d = this.drag; if (!d) return;
    const x = e.offsetX, y = e.offsetY;
    if (d.kind === 'seek') { this.api.onSeek?.(Math.max(0, this.snap(this.xb(x)))); return; }
    if (d.kind === 'keys') { const p = this.yp(y); if (p !== d.last) { d.last = p; this.api.onPreview?.(p); } return; }
    if (d.kind === 'pan') { this.x0 = Math.max(0, d.x0 - (x - d.sx) / this.ppb); this.top = d.top + Math.round((y - d.sy) / this.rowH); this.clampY(); d.moved = true; this.draw(); return; }
    const db = (x - d.sx) / this.ppb, dp = -Math.round((y - d.sy) / this.rowH);
    if (!d.moved && Math.abs(x - d.sx) < 4 && Math.abs(y - d.sy) < 4) return;
    d.moved = true;
    for (const o of d.orig) {
      if (d.kind === 'move') { o.n.t = Math.max(0, this.snap(o.t + db)); const np = Math.max(0, Math.min(127, o.p + dp)); if (np !== o.n.p && d.orig.length === 1) this.api.onPreview?.(np); o.n.p = np; }
      else o.n.d = Math.max(this.grid / 2, this.snap(o.t + o.d + db) - o.t || this.grid);
    }
    this.draw();
  }
  up(e) {
    this.pointers.delete(e.pointerId);
    if (this.pointers.size < 2) this.pinch = null;
    const d = this.drag; this.drag = null;
    if (d && (d.kind === 'move' || d.kind === 'resize') && d.moved) { this.track.notes.sort((a, b) => a.t - b.t); this.api.onChange?.(); }
  }
  dbl(e) { const h = this.hit(e.offsetX, e.offsetY); if (h) { this.deleteNotes([h.n]); } }
  deleteNotes(list = [...this.sel]) {
    const t = this.track; if (!t || !list.length) return;
    const s = new Set(list); t.notes = t.notes.filter(n => !s.has(n)); this.sel.clear(); this.api.onChange?.(); this.draw();
  }
  wheel(e) {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) { this.zoomX(e.deltaY < 0 ? 1.12 : 1 / 1.12, e.offsetX); return; }
    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) this.x0 = Math.max(0, this.x0 + (e.deltaX || e.deltaY) / this.ppb);
    else { this.top += Math.sign(e.deltaY) * -2; this.clampY(); }
    this.draw();
  }

  draw() {
    const g = this.g, W = this.w, H = this.h, song = this.song; if (!song) return;
    const css = getComputedStyle(document.documentElement);
    const C = k => css.getPropertyValue(k).trim();
    const bg = C('--roll-bg'), lane = C('--roll-lane'), line = C('--roll-line'), bar = C('--roll-bar'), txt = C('--txt2'), accent = C('--accent');
    g.fillStyle = bg; g.fillRect(0, 0, W, H);
    const bpb = song.beatsPerBar || 4;
    const pLo = this.yp(H) - 1, pHi = this.top + 1;
    // filas (teclas negras más oscuras)
    for (let p = pLo; p <= pHi; p++) {
      const y = this.py(p);
      if (BLACK.includes(mod(p))) { g.fillStyle = lane; g.fillRect(KEYW, y, W - KEYW, this.rowH); }
      if (mod(p) === 0) { g.fillStyle = line; g.fillRect(KEYW, y + this.rowH - 1, W - KEYW, 1); }
    }
    // líneas de tiempo
    const b0 = Math.floor(this.x0), b1 = Math.ceil(this.xb(W));
    const sub = this.ppb >= 36 ? this.grid : 1;
    for (let b = Math.floor(this.x0 / sub) * sub; b <= b1; b += sub) {
      const x = Math.round(this.bx(b)) + 0.5; if (x < KEYW) continue;
      const isBar = Math.abs(b / bpb - Math.round(b / bpb)) < 1e-6, isBeat = Math.abs(b - Math.round(b)) < 1e-6;
      g.fillStyle = isBar ? bar : line; g.globalAlpha = isBar ? 1 : isBeat ? 0.9 : 0.4;
      g.fillRect(x, RULER + CHORDS, 1, H);
    }
    g.globalAlpha = 1;
    // notas de otras pistas (fantasma)
    const cur = this.track;
    for (const t of song.tracks) {
      if (t === cur || t.inst === 'drums' || t.hidden) continue;
      g.fillStyle = t.color || '#888'; g.globalAlpha = 0.22;
      for (const n of t.notes) { if (n.t > b1 || n.t + n.d < this.x0) continue; const x = this.bx(n.t), y = this.py(n.p); g.fillRect(x, y + 1, Math.max(2, n.d * this.ppb - 1), this.rowH - 2); }
    }
    g.globalAlpha = 1;
    // notas de la pista actual
    if (cur) {
      if (cur.inst === 'drums') { g.fillStyle = txt; g.font = '12px system-ui'; g.fillText('La batería se edita mejor en tu programa de música (exporta el MIDI).', KEYW + 12, RULER + CHORDS + 20); }
      for (const n of cur.notes) {
        if (n.t > b1 || n.t + n.d < this.x0) continue;
        const x = this.bx(n.t), y = this.py(n.p), w = Math.max(3, n.d * this.ppb - 1);
        if (y < RULER + CHORDS - this.rowH || y > H) continue;
        const s = this.sel.has(n);
        g.fillStyle = s ? accent : (cur.color || accent);
        g.globalAlpha = 0.55 + 0.45 * Math.min(1, (n.v ?? 90) / 127);
        roundRect(g, x, y + 1, w, this.rowH - 2, Math.min(4, this.rowH / 3)); g.fill();
        g.globalAlpha = 1;
        if (s) { g.strokeStyle = '#fff'; g.lineWidth = 1.5; g.stroke(); }
        if (w > 30 && this.rowH >= 12) { g.fillStyle = 'rgba(0,0,0,.55)'; g.font = `${Math.min(11, this.rowH - 3)}px system-ui`; g.fillText(noteName(n.p + (song.transpose || 0)), x + 3, y + this.rowH - 3); }
      }
    }
    // teclado
    for (let p = pLo; p <= pHi; p++) {
      const y = this.py(p), black = BLACK.includes(mod(p));
      g.fillStyle = black ? '#2a2a2e' : '#f4f4f6'; g.fillRect(0, y, KEYW - (black ? 14 : 0), this.rowH);
      g.fillStyle = 'rgba(0,0,0,.15)'; g.fillRect(0, y + this.rowH - 1, KEYW, 1);
      if (mod(p) === 0 && this.rowH >= 9) { g.fillStyle = '#555'; g.font = '9px system-ui'; g.fillText(noteName(p), 3, y + this.rowH - 2); }
    }
    // regla y acordes
    g.fillStyle = C('--panel'); g.fillRect(0, 0, W, RULER + CHORDS);
    g.fillStyle = line; g.fillRect(0, RULER + CHORDS - 1, W, 1); g.fillRect(0, RULER - 1, W, 1);
    g.font = '11px system-ui'; g.fillStyle = txt;
    for (let b = Math.floor(this.x0 / bpb) * bpb; b <= b1; b += bpb) {
      const x = this.bx(b); if (x < KEYW - 1) continue;
      g.fillRect(x, 0, 1, RULER); g.fillText(String(b / bpb + 1), x + 3, 14);
    }
    const chords = [...(song.chords || [])].sort((a, b) => a.beat - b.beat);
    g.font = '600 12px system-ui';
    chords.forEach((c, i) => {
      const end = chords[i + 1]?.beat ?? c.beat + bpb; if (end < this.x0 || c.beat > b1) return;
      const x = Math.max(KEYW, this.bx(c.beat)), x2 = this.bx(end);
      g.fillStyle = accent; g.globalAlpha = 0.14; g.fillRect(x + 1, RULER + 2, x2 - x - 2, CHORDS - 5); g.globalAlpha = 1;
      g.fillStyle = C('--txt'); g.fillText(chordName({ root: c.root + (song.transpose || 0), q: c.q }), x + 5, RULER + 16);
    });
    g.fillStyle = C('--panel'); g.fillRect(0, 0, KEYW, RULER + CHORDS);
    g.fillStyle = txt; g.font = '10px system-ui'; g.fillText('compás', 4, 14); g.fillText('acorde', 4, RULER + 15);
    // cursor de reproducción
    if (this.playhead != null) { const x = this.bx(this.playhead); if (x >= KEYW) { g.fillStyle = '#ff3b30'; g.fillRect(x, 0, 2, H); } }
  }
}
function roundRect(g, x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }
