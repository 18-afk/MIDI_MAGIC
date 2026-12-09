// Motor de sonido: sampler con samples reales (piano de cola, trompetas, violines...),
// batería, reverb de sala y mezcla. Sirve para tocar en vivo y para exportar WAV/MP3.

export const INSTRUMENTS = {
  piano:     { name: 'Piano de cola (balada)', dir: 'piano', layers: ['s', 'h'], attack: 0.002, release: 0.45, gain: 0.9, rev: 0.28 },
  trumpet:   { name: 'Trompeta', dir: 'trumpet', brass: true, vib: 14, scoop: 35, attack: 0.012, release: 0.11, gain: 0.85, rev: 0.22 },
  trumpets:  { name: 'Trompetas (sección mariachi)', dir: 'trumpet', brass: true, vib: 12, scoop: 30, attack: 0.012, release: 0.11, gain: 0.7, rev: 0.24, section: 2 },
  horn:      { name: 'Corno francés', dir: 'horn', brass: true, vib: 5, attack: 0.04, release: 0.2, gain: 0.8, rev: 0.32 },
  trombone:  { name: 'Trombón', dir: 'trombone', brass: true, vib: 6, scoop: 25, attack: 0.02, release: 0.12, gain: 0.75, rev: 0.25 },
  brass:     { name: 'Sección de metales', dir: 'brass', attack: 0.01, release: 0.12, gain: 0.7, rev: 0.25 },
  sax:       { name: 'Saxofón', dir: 'sax', vib: 10, attack: 0.02, release: 0.12, gain: 0.8, rev: 0.25 },
  violins:   { name: 'Violines', dir: 'violins', attack: 0.09, release: 0.35, gain: 0.75, rev: 0.32 },
  cellos:    { name: 'Chelos', dir: 'cellos', attack: 0.1, release: 0.35, gain: 0.7, rev: 0.3 },
  nylon:     { name: 'Guitarra / requinto', dir: 'nylon', attack: 0.002, release: 0.3, gain: 0.8, rev: 0.2 },
  vihuela:   { name: 'Vihuela', dir: 'nylon', attack: 0.002, release: 0.12, gain: 0.55, rev: 0.15, bright: true },
  guitarron: { name: 'Guitarrón', dir: 'nylon', down: 12, attack: 0.002, release: 0.15, gain: 1.0, rev: 0.1, lp: 900 },
  bass:      { name: 'Bajo eléctrico', dir: 'bass', attack: 0.004, release: 0.08, gain: 0.95, rev: 0.03 },
  upright:   { name: 'Contrabajo', dir: 'upright', attack: 0.01, release: 0.1, gain: 0.95, rev: 0.06 },
  pad:       { name: 'Pad cálido', dir: 'pad', attack: 0.5, release: 1.2, gain: 0.5, rev: 0.4 },
  choir:     { name: 'Coro', dir: 'choir', attack: 0.35, release: 0.9, gain: 0.5, rev: 0.45 },
  accordion: { name: 'Acordeón', dir: 'accordion', attack: 0.03, release: 0.12, gain: 0.6, rev: 0.15 },
  drums:     { name: 'Batería y percusión', dir: 'drums', drums: true, gain: 0.9, rev: 0.12 },
};
export const MELODY_INSTS = ['piano', 'trumpet', 'trumpets', 'violins', 'sax', 'horn', 'trombone', 'nylon', 'choir', 'accordion', 'cellos'];

// Mapa General MIDI de batería que trae la app
export const DR = { kick: 36, stick: 37, snare: 38, clap: 39, hat: 42, pedal: 44, open: 46, crash: 49, ride: 51, tomL: 45, tomM: 47, tomH: 50, tamb: 54, cowbell: 56, bongoH: 60, bongoL: 61, congaMute: 62, congaH: 63, congaL: 64, timbH: 65, timbL: 66, cabasa: 69, maracas: 70, guiroS: 73, guiroL: 74, claves: 75 };

const BASE = new URL('../samples/', import.meta.url).href;
let manifest = null;
const buffers = {}; // dir -> {layer -> [{m, tune, buf}]}
const loading = {};

async function getManifest() { if (!manifest) manifest = await (await fetch(BASE + 'manifest.json')).json(); return manifest; }
let decodeCtx = null;
async function decode(url) {
  const r = await fetch(url); if (!r.ok) throw new Error('No se pudo bajar ' + url);
  const ab = await r.arrayBuffer();
  decodeCtx = decodeCtx || new OfflineAudioContext(2, 44100, 44100);
  return await new Promise((res, rej) => decodeCtx.decodeAudioData(ab, res, rej));
}
export async function loadInstrument(id, onP) {
  const def = INSTRUMENTS[id]; if (!def) return;
  const dir = def.dir;
  if (buffers[dir]) return;
  if (loading[dir]) return loading[dir];
  loading[dir] = (async () => {
    const man = await getManifest(), m = man[dir], out = {};
    if (def.drums) {
      const files = Object.entries(m.files);
      const res = await Promise.all(files.map(([n, f]) => decode(BASE + dir + '/' + f).then(b => [n, b])));
      buffers[dir] = { drums: Object.fromEntries(res) };
      return;
    }
    const jobs = [];
    for (const [layer, notes] of Object.entries(m.layers)) {
      out[layer] = [];
      for (const [midi, info] of Object.entries(notes)) jobs.push(decode(BASE + dir + '/' + info.f).then(buf => out[layer].push({ m: +midi, tune: info.t || 0, buf })));
    }
    let done = 0; await Promise.all(jobs.map(j => j.then(() => onP?.(++done / jobs.length))));
    for (const l in out) out[l].sort((a, b) => a.m - b.m);
    buffers[dir] = out;
  })();
  try { await loading[dir]; } finally { delete loading[dir]; }
}
export const isLoaded = id => !!buffers[INSTRUMENTS[id]?.dir];

function pick(list, p) {
  let best = list[0], bd = 1e9;
  for (const s of list) { const d = Math.abs(p - s.m) + (p < s.m ? 0.25 : 0); if (d < bd) { bd = d; best = s; } } // mejor estirar hacia arriba que hacia abajo
  return best;
}

function makeImpulse(ctx, sec = 2.4, decay = 3.2) {
  const sr = ctx.sampleRate, len = Math.floor(sr * sec), ir = ctx.createBuffer(2, len, sr);
  for (let c = 0; c < 2; c++) {
    const d = ir.getChannelData(c); let lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / sr, pre = t < 0.018 ? 0 : 1;
      lp = lp * 0.55 + (Math.random() * 2 - 1) * 0.45; // un poco más oscuro, como sala
      d[i] = pre * lp * Math.pow(1 - i / len, decay) * (t < 0.08 ? 0.6 + Math.random() * 0.8 : 1);
    }
  }
  return ir;
}

// Cadena de mezcla para un contexto (en vivo u offline)
export function createMixer(ctx) {
  const master = ctx.createGain(); master.gain.value = 0.8;
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -14; comp.knee.value = 10; comp.ratio.value = 3; comp.attack.value = 0.01; comp.release.value = 0.2;
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -2; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.002; limiter.release.value = 0.1;
  master.connect(comp); comp.connect(limiter); limiter.connect(ctx.destination);
  const rev = ctx.createConvolver(); rev.buffer = makeImpulse(ctx);
  const revIn = ctx.createGain(); revIn.gain.value = 1; revIn.connect(rev); rev.connect(master);
  const buses = new Map();
  function bus(track) {
    let b = buses.get(track.id);
    if (!b) {
      const g = ctx.createGain(), pan = ctx.createStereoPanner(), send = ctx.createGain();
      g.connect(pan); pan.connect(master); pan.connect(send); send.connect(revIn);
      b = { g, pan, send }; buses.set(track.id, b);
    }
    return b;
  }
  function update(tracks) {
    const solo = tracks.some(t => t.solo);
    for (const t of tracks) {
      const b = bus(t), def = INSTRUMENTS[t.inst] || {};
      const on = !t.mute && (!solo || t.solo);
      b.g.gain.setTargetAtTime(on ? (t.vol ?? 0.8) * (def.gain ?? 1) : 0, ctx.currentTime, 0.02);
      b.pan.pan.value = t.pan ?? 0;
      b.send.gain.value = (def.rev ?? 0.2) * (t.rev ?? 1);
    }
  }
  return { ctx, master, bus, update, buses };
}

// Toca una nota. Devuelve el nodo fuente (para poder pararlo).
export function playNote(mix, track, n, when, durSec, opts = {}) {
  const ctx = mix.ctx, def = INSTRUMENTS[track.inst], set = buffers[def?.dir];
  if (!set) return null;
  const b = mix.bus(track);
  const vel = Math.max(1, Math.min(127, n.v ?? 90)) / 127;
  if (def.drums) {
    const buf = set.drums[n.p]; if (!buf) return null;
    const src = ctx.createBufferSource(); src.buffer = buf;
    const g = ctx.createGain(); g.gain.value = Math.pow(vel, 1.4) * 1.1;
    src.connect(g); g.connect(b.g); src.start(when); return [src];
  }
  const players = def.section && !opts.noSection ? def.section : 1;
  const srcs = [];
  for (let k = 0; k < players; k++) {
    const det = players > 1 ? (k === 0 ? -5 : 6) : 0, dt = players > 1 ? k * 0.012 : 0, pn = players > 1 ? (k === 0 ? -0.35 : 0.35) : 0;
    srcs.push(...voice(ctx, def, set, b, n.p, vel, when + dt, durSec, det, pn, players));
  }
  return srcs;
}

function voice(ctx, def, set, bus, p, vel, when, durSec, detCents, pan, players) {
  const out = [];
  let layers;
  if (def.layers) {
    // piano: mezcla capas suave/fuerte según la fuerza
    const x = Math.max(0, Math.min(1, (vel - 0.45) / 0.4));
    layers = [[def.layers[0], 1 - x], [def.layers[1], x]].filter(l => l[1] > 0.02);
  } else layers = [[Object.keys(set)[0], 1]];
  const target = p + (def.down || 0);
  const rel = def.release ?? 0.2, att = def.attack ?? 0.005;
  const amp = Math.pow(vel, 1.5) / Math.sqrt(players);
  const end = when + Math.max(0.03, durSec);
  for (const [layer, w] of layers) {
    const s = pick(set[layer], target);
    const src = ctx.createBufferSource(); src.buffer = s.buf;
    const rate = Math.pow(2, (target - s.m + s.tune) / 12) / (def.down ? Math.pow(2, def.down / 12) : 1) * Math.pow(2, detCents / 1200);
    src.playbackRate.setValueAtTime(rate, when);
    if (def.scoop && durSec > 0.12) { // ataque "de abajo" como los trompetistas
      src.playbackRate.setValueAtTime(rate * Math.pow(2, -def.scoop * vel / 1200), when);
      src.playbackRate.linearRampToValueAtTime(rate, when + 0.06);
    }
    let node = src;
    if (def.brass || def.lp || def.bright) {
      const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.Q.value = 0.6;
      f.frequency.value = def.lp || (def.bright ? 9000 : 1400 + Math.pow(vel, 2) * 9000);
      if (def.brass) { // al soplar, el sonido abre
        f.frequency.setValueAtTime(f.frequency.value * 0.55, when);
        f.frequency.linearRampToValueAtTime(f.frequency.value, when + 0.08);
      }
      node.connect(f); node = f;
    }
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, when);
    g.gain.linearRampToValueAtTime(amp * w, when + att);
    if (def.brass && durSec > 0.3) g.gain.setTargetAtTime(amp * w * 0.82, when + att + 0.05, 0.15); // la nota se asienta después del ataque
    g.gain.setTargetAtTime(0, end, rel / 3);
    node.connect(g);
    if (pan) { const pn = ctx.createStereoPanner(); pn.pan.value = pan; g.connect(pn); pn.connect(bus.g); } else g.connect(bus.g);
    if (def.vib && durSec > 0.45) { // vibrato que entra poco a poco
      const lfo = ctx.createOscillator(), lg = ctx.createGain();
      lfo.frequency.value = 5.2 + Math.random() * 0.6;
      const depth = rate * (Math.pow(2, def.vib / 1200) - 1);
      lg.gain.setValueAtTime(0, when); lg.gain.setValueAtTime(0, when + 0.28); lg.gain.linearRampToValueAtTime(depth, when + 0.7);
      lfo.connect(lg); lg.connect(src.playbackRate); lfo.start(when); lfo.stop(end + rel * 2);
      out.push(lfo);
    }
    src.start(when); src.stop(end + rel * 2.5);
    out.push(src);
  }
  return out;
}

// Lista plana de eventos en segundos para una canción
export function songEvents(song, fromBeat = 0) {
  const spb = 60 / song.bpm, ev = [];
  for (const t of song.tracks) for (const n of t.notes) {
    if (n.t + n.d <= fromBeat && n.t < fromBeat) continue;
    if (n.t < fromBeat) continue;
    const p = t.inst === 'drums' ? n.p : n.p + (song.transpose || 0);
    ev.push({ time: (n.t - fromBeat) * spb + (n.h || 0), dur: n.d * spb, track: t, n: { ...n, p } });
  }
  ev.sort((a, b) => a.time - b.time);
  return ev;
}

export function songLengthBeats(song) {
  let e = 0; for (const t of song.tracks) for (const n of t.notes) e = Math.max(e, n.t + n.d);
  return e;
}

// Render offline a AudioBuffer (para WAV/MP3)
export async function renderSong(song, { onlyTracks = null, withOriginal = 0, original = null, onP } = {}) {
  const tracks = song.tracks.filter(t => !onlyTracks || onlyTracks.includes(t.id));
  for (const t of tracks) await loadInstrument(t.inst);
  const spb = 60 / song.bpm, lenSec = songLengthBeats({ tracks }) * spb + 3;
  const sr = 44100, ctx = new OfflineAudioContext(2, Math.ceil(lenSec * sr), sr);
  const mix = createMixer(ctx); mix.update(song.tracks);
  for (const t of song.tracks) if (!tracks.includes(t)) mix.bus(t).g.gain.value = 0;
  const ev = songEvents({ ...song, tracks }, 0);
  for (const e of ev) playNote(mix, e.track, e.n, e.time + 0.05, e.dur);
  if (withOriginal > 0 && original) {
    const src = ctx.createBufferSource(); src.buffer = original.buffer; src.playbackRate.value = song.bpm / original.bpm;
    const g = ctx.createGain(); g.gain.value = withOriginal; src.connect(g); g.connect(mix.master);
    const startAt = original.offsetSec; // segundo del audio que corresponde al tiempo 0
    if (startAt >= 0) src.start(0.05, startAt); else src.start(0.05 - startAt * original.bpm / song.bpm, 0);
  }
  onP?.(0.1);
  const buf = await ctx.startRendering();
  onP?.(1);
  return buf;
}

// medio segundo de silencio en WAV (para que iOS use el canal de música)
const SILENCE = (() => { const n = 4410, b = new DataView(new ArrayBuffer(44 + n * 2)); const w = (o, s) => { for (let i = 0; i < s.length; i++) b.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); b.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true); b.setUint32(24, 8820, true); b.setUint32(28, 17640, true); b.setUint16(32, 2, true); b.setUint16(34, 16, true); w(36, 'data'); b.setUint32(40, n * 2, true);
  let s = ''; const u = new Uint8Array(b.buffer); for (const x of u) s += String.fromCharCode(x); return 'data:audio/wav;base64,' + btoa(s); })();

// Transporte en vivo con programación anticipada
export class Player {
  constructor() { this.ctx = null; this.mix = null; this.playing = false; this.active = new Set(); this.origVol = 0.6; this.metro = false; }
  ensure() {
    if (!this.ctx) {
      // iPhone: que suene aunque el switch de silencio esté puesto
      try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
      if (!navigator.audioSession) { try { const a = new Audio(SILENCE); a.loop = true; a.setAttribute('playsinline', ''); a.play().catch(() => {}); this.silence = a; } catch {} }
      this.ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' }); this.mix = createMixer(this.ctx);
    }
    if (this.ctx.state !== 'running') this.ctx.resume();
    return this.ctx;
  }
  async preview(track, p, v = 96, dur = 0.5) {
    this.ensure(); await loadInstrument(track.inst); this.mix.update([track]);
    const s = playNote(this.mix, track, { p, v }, this.ctx.currentTime + 0.01, dur); s?.forEach(x => this.active.add(x));
  }
  async play(song, fromBeat, original, onTick) {
    this.stop();
    const ctx = this.ensure();
    await Promise.all(song.tracks.filter(t => t.notes.length).map(t => loadInstrument(t.inst)));
    this.song = song; this.mix.update(song.tracks);
    this.events = songEvents(song, fromBeat); this.idx = 0;
    this.t0 = ctx.currentTime + 0.12; this.fromBeat = fromBeat; this.playing = true; this.onTick = onTick;
    const spb = 60 / song.bpm;
    if (original && this.origVol > 0) {
      const src = ctx.createBufferSource(); src.buffer = original.buffer; src.playbackRate.value = song.bpm / original.bpm;
      const g = ctx.createGain(); g.gain.value = this.origVol; src.connect(g); g.connect(this.mix.master);
      const at = original.offsetSec + fromBeat * 60 / original.bpm;
      if (at >= 0) src.start(this.t0, at); else src.start(this.t0 - at * original.bpm / song.bpm, 0);
      this.orig = { src, g }; this.active.add(src);
    }
    this.metroNext = Math.ceil(fromBeat);
    const tick = () => {
      if (!this.playing) return;
      const now = ctx.currentTime, horizon = now + 0.25;
      while (this.idx < this.events.length && this.t0 + this.events[this.idx].time < horizon) {
        const e = this.events[this.idx++];
        const when = Math.max(now, this.t0 + e.time);
        const s = playNote(this.mix, e.track, e.n, when, e.dur);
        if (s) for (const x of s) { this.active.add(x); x.onended = () => this.active.delete(x); }
      }
      if (this.metro) {
        while (this.t0 + (this.metroNext - fromBeat) * spb < horizon) {
          const when = this.t0 + (this.metroNext - fromBeat) * spb;
          if (when >= now) this.click(when, this.metroNext % (song.beatsPerBar || 4) === 0);
          this.metroNext++;
        }
      }
      const beat = fromBeat + (now - this.t0) / spb;
      onTick?.(Math.max(fromBeat, beat));
      if (this.idx >= this.events.length && now > this.t0 + (this.events.at(-1)?.time ?? 0) + (this.events.at(-1)?.dur ?? 0) + 1.5 && !this.orig) { this.stop(); onTick?.(null); return; }
      this.raf = setTimeout(tick, 30);
    };
    tick();
  }
  click(when, accent) {
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.frequency.value = accent ? 1760 : 1320; g.gain.setValueAtTime(0.25, when); g.gain.exponentialRampToValueAtTime(0.001, when + 0.05);
    o.connect(g); g.connect(this.ctx.destination); o.start(when); o.stop(when + 0.06);
  }
  setOrigVol(v) { this.origVol = v; if (this.orig) this.orig.g.gain.value = v; }
  updateMix(tracks) { this.mix?.update(tracks); }
  stop() {
    this.playing = false; clearTimeout(this.raf);
    if (this.ctx) {
      const t = this.ctx.currentTime;
      for (const s of this.active) { try { s.stop(t + 0.03); } catch {} }
    }
    this.active.clear(); this.orig = null;
  }
}
