// Utilidades de audio: FFT, remuestreo, aislar el centro (voz), tempo, tonalidad y acordes.
import { mod, MAJOR, MINOR, diatonicChords } from './theory.js';

export const yieldUI = () => new Promise(r => setTimeout(r, 0));

// ---------- FFT radix-2 compleja en sitio ----------
const fftCache = new Map();
function fftTables(n) {
  let t = fftCache.get(n);
  if (t) return t;
  const rev = new Uint32Array(n), bits = Math.log2(n);
  for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b); rev[i] = r; }
  const cos = new Float32Array(n / 2), sin = new Float32Array(n / 2);
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / n); sin[i] = -Math.sin(2 * Math.PI * i / n); }
  t = { rev, cos, sin }; fftCache.set(n, t); return t;
}
export function fft(re, im, inverse = false) {
  const n = re.length, { rev, cos, sin } = fftTables(n);
  for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1, step = n / size;
    for (let i = 0; i < n; i += size) {
      for (let j = 0, k = 0; j < half; j++, k += step) {
        const wr = cos[k], wi = inverse ? -sin[k] : sin[k];
        const a = i + j, b = a + half;
        const xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}
export const hann = n => { const w = new Float32Array(n); for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n); return w; };

// ---------- Decodificar y remuestrear ----------
export async function decodeFile(file) {
  const buf = await file.arrayBuffer();
  const ctx = new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(2, 44100, 44100);
  return await new Promise((res, rej) => { const p = ctx.decodeAudioData(buf, res, rej); if (p && p.catch) p.catch(rej); });
}
export async function resample(channels, srcRate, dstRate, outChannels = channels.length) {
  const len = Math.ceil(channels[0].length * dstRate / srcRate);
  const ctx = new OfflineAudioContext(outChannels, len, dstRate);
  const b = ctx.createBuffer(channels.length, channels[0].length, srcRate);
  channels.forEach((c, i) => b.copyToChannel(c, i));
  const s = ctx.createBufferSource(); s.buffer = b; s.connect(ctx.destination); s.start();
  const r = await ctx.startRendering();
  return Array.from({ length: outChannels }, (_, i) => r.getChannelData(i));
}
export function toMono(ab) {
  if (ab.numberOfChannels === 1) return ab.getChannelData(0).slice();
  const l = ab.getChannelData(0), r = ab.getChannelData(1), m = new Float32Array(l.length);
  for (let i = 0; i < l.length; i++) m[i] = (l[i] + r[i]) * 0.5;
  return m;
}

// ---------- Aislar el centro (donde casi siempre está la voz) ----------
// Máscara por frecuencia: se queda con lo que suena igual en los dos canales,
// y solo en el rango de la voz (90 Hz a 5 kHz). Rápido, sin IA.
export async function isolateCenter(L, R, sr, onP = () => {}) {
  const N = 2048, H = 512, w = hann(N), len = L.length;
  const out = new Float32Array(len + N), norm = new Float32Array(len + N);
  const lr = new Float32Array(N), li = new Float32Array(N), rr = new Float32Array(N), ri = new Float32Array(N);
  const lo = Math.floor(90 * N / sr), hi = Math.ceil(5000 * N / sr);
  const frames = Math.ceil(len / H);
  for (let f = 0, pos = -N / 2; f < frames; f++, pos += H) {
    for (let i = 0; i < N; i++) { const j = pos + i; const a = j >= 0 && j < len; lr[i] = a ? L[j] * w[i] : 0; rr[i] = a ? R[j] * w[i] : 0; li[i] = 0; ri[i] = 0; }
    fft(lr, li); fft(rr, ri);
    for (let k = 0; k <= N / 2; k++) {
      let g = 0;
      if (k >= lo && k <= hi) {
        const dr = lr[k] - rr[k], di = li[k] - ri[k], sr_ = lr[k] + rr[k], si = li[k] + ri[k];
        const side = Math.hypot(dr, di), mid = Math.hypot(sr_, si) + 1e-9;
        const sim = Math.max(0, 1 - side / mid);
        g = sim * sim * sim;
      }
      const mr = (lr[k] + rr[k]) * 0.5 * g, mi = (li[k] + ri[k]) * 0.5 * g;
      lr[k] = mr; li[k] = mi;
      if (k > 0 && k < N / 2) { lr[N - k] = mr; li[N - k] = -mi; }
    }
    fft(lr, li, true);
    for (let i = 0; i < N; i++) { const j = pos + i + N / 2; if (j >= 0 && j < out.length) { out[j] += lr[i] * w[i]; norm[j] += w[i] * w[i]; } }
    if (f % 400 === 0) { onP(f / frames); await yieldUI(); }
  }
  const res = new Float32Array(len);
  for (let i = 0; i < len; i++) { const j = i + N / 2; res[i] = norm[j] > 1e-6 ? out[j] / norm[j] : 0; }
  return res;
}

// ---------- Análisis: espectrograma ligero para tempo, tono y acordes ----------
// Trabaja con audio mono a 22050 Hz.
export async function analyze(mono, sr = 22050, onP = () => {}) {
  const N = 4096, H = 512, w = hann(N), fps = sr / H;
  const frames = Math.max(1, Math.floor((mono.length - N) / H) + 1);
  const re = new Float32Array(N), im = new Float32Array(N);
  const nb = N / 2 + 1;
  // mapa de bins a clase de nota (50 Hz - 2500 Hz) y banda baja (para bajo/bombo)
  const pcOf = new Int8Array(nb).fill(-1), wOf = new Float32Array(nb);
  for (let k = 1; k < nb; k++) {
    const f = k * sr / N;
    if (f < 55 || f > 2500) continue;
    const midi = 69 + 12 * Math.log2(f / 440), near = Math.round(midi), dev = Math.abs(midi - near);
    if (dev > 0.4) continue;
    pcOf[k] = mod(near); wOf[k] = (1 - dev / 0.4) * (f < 250 ? 0.6 : 1);
  }
  const bassBin = Math.floor(180 * N / sr);
  const chroma = new Float32Array(frames * 12), bassChroma = new Float32Array(frames * 12);
  const flux = new Float32Array(frames), lowFlux = new Float32Array(frames), energy = new Float32Array(frames);
  let prev = new Float32Array(nb), cur = new Float32Array(nb);
  for (let f = 0; f < frames; f++) {
    const o = f * H;
    for (let i = 0; i < N; i++) { re[i] = mono[o + i] * w[i]; im[i] = 0; }
    fft(re, im);
    let fl = 0, lf = 0, en = 0;
    for (let k = 0; k < nb; k++) {
      const mag = Math.hypot(re[k], im[k]);
      const lm = Math.log1p(mag * 10);
      cur[k] = lm;
      const d = lm - prev[k];
      if (d > 0) { if (k < 512) fl += d; if (k <= bassBin) lf += d; }
      en += mag * mag;
      const pc = pcOf[k];
      if (pc >= 0) { chroma[f * 12 + pc] += mag * wOf[k]; if (k <= bassBin) bassChroma[f * 12 + pc] += mag * wOf[k]; }
    }
    flux[f] = fl; lowFlux[f] = lf; energy[f] = Math.sqrt(en / nb);
    const t = prev; prev = cur; cur = t;
    if (f % 300 === 0) { onP(f / frames); await yieldUI(); }
  }
  return { fps, frames, chroma, bassChroma, flux, lowFlux, energy, hop: H, sr };
}

function normalizeEnv(x) {
  // quita la tendencia lenta y deja solo los ataques
  const n = x.length, out = new Float32Array(n), win = 16;
  let acc = 0; const q = [];
  for (let i = 0; i < n; i++) {
    acc += x[i]; q.push(x[i]); if (q.length > win * 2) acc -= q.shift();
    out[i] = Math.max(0, x[i] - acc / q.length);
  }
  let mx = 0; for (const v of out) mx = Math.max(mx, v);
  if (mx > 0) for (let i = 0; i < n; i++) out[i] /= mx;
  return out;
}
function autocorr(env, lag) { let s = 0; for (let i = lag; i < env.length; i++) s += env[i] * env[i - lag]; return s / (env.length - lag); }

// Tempo (BPM), fase del primer tiempo y compás 3/4 o 4/4.
export function detectTempo(an) {
  const env = normalizeEnv(an.flux), low = normalizeEnv(an.lowFlux), fps = an.fps;
  let best = null;
  const scores = [];
  for (let bpm = 50; bpm <= 200; bpm += 0.5) {
    const lag = 60 * fps / bpm;
    const l0 = Math.floor(lag), fr = lag - l0;
    const ac = autocorr(env, l0) * (1 - fr) + autocorr(env, l0 + 1) * fr;
    const ac2 = autocorr(env, Math.round(lag * 2)) * 0.5;
    const prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 105) / 0.9, 2));
    const s = (ac + ac2) * prior;
    scores.push([bpm, s]);
    if (!best || s > best[1]) best = [bpm, s];
  }
  let bpm = best[0];
  // fase: dónde caen los ataques
  const period = 60 * fps / bpm;
  let bestPh = 0, bestS = -1;
  for (let ph = 0; ph < period; ph += 0.5) {
    let s = 0, n = 0;
    for (let t = ph; t < env.length - 1; t += period) { const i = Math.round(t); s += env[i] + 0.5 * (env[i - 1] || 0) + 0.5 * (env[i + 1] || 0) + low[i] * 0.8; n++; }
    s /= Math.max(1, n);
    if (s > bestS) { bestS = s; bestPh = ph; }
  }
  // compás: acentos de graves cada 3 o cada 4 tiempos
  const acc = m => { let bestP = 0, bestV = -1; for (let p = 0; p < m; p++) { let s = 0, n = 0; for (let b = p; ; b += m) { const i = Math.round(bestPh + b * period); if (i >= low.length) break; s += low[i]; n++; } s /= Math.max(1, n); if (s > bestV) { bestV = s; bestP = p; } } return [bestP, bestV]; };
  const a3 = autocorr(low, Math.round(period * 3)), a4 = autocorr(low, Math.round(period * 4));
  const beatsPerBar = a3 > a4 * 1.15 ? 3 : 4;
  const [downIdx] = acc(beatsPerBar);
  let offsetSec = (bestPh + downIdx * period) / fps;
  // que el compás 1 empiece en o antes del comienzo
  const barSec = beatsPerBar * 60 / bpm;
  while (offsetSec > barSec) offsetSec -= barSec;
  return { bpm: Math.round(bpm * 10) / 10, offsetSec, beatsPerBar };
}

// Tonalidad (Krumhansl-Schmuckler) con el croma total y, si hay, las notas de la melodía.
const KMaj = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KMin = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
function corr(a, b) { const n = a.length, ma = a.reduce((x, y) => x + y) / n, mb = b.reduce((x, y) => x + y) / n; let s = 0, sa = 0, sb = 0; for (let i = 0; i < n; i++) { s += (a[i] - ma) * (b[i] - mb); sa += (a[i] - ma) ** 2; sb += (b[i] - mb) ** 2; } return s / Math.sqrt(sa * sb + 1e-12); }
export function detectKey(pcHist) {
  let best = null;
  for (let t = 0; t < 12; t++) for (const [mode, prof] of [['major', KMaj], ['minor', KMin]]) {
    const rot = Array.from({ length: 12 }, (_, i) => prof[mod(i - t)]);
    const c = corr(pcHist, rot);
    if (!best || c > best.c) best = { tonic: t, mode, c };
  }
  return { tonic: best.tonic, mode: best.mode };
}
export function chromaTotal(an) {
  const h = new Float32Array(12);
  for (let f = 0; f < an.frames; f++) for (let p = 0; p < 12; p++) h[p] += an.chroma[f * 12 + p];
  return Array.from(h);
}

// Acordes por tiempo, suavizados (Viterbi) y con preferencia por los acordes de la tonalidad.
export function detectChords(an, tempo, key, totalBeats) {
  const { fps } = an, spb = 60 / tempo.bpm;
  const cands = [];
  for (let r = 0; r < 12; r++) for (const q of ['', 'm', '7']) cands.push({ root: r, q });
  const dia = diatonicChords(key);
  const isDia = c => dia.some(d => d.root === c.root && (d.q === c.q || (d.q === '7' && c.q === '') || (d.q === '' && c.q === '7')));
  const tmpl = cands.map(c => { const v = new Float32Array(12); const iv = c.q === 'm' ? [0, 3, 7] : c.q === '7' ? [0, 4, 7, 10] : [0, 4, 7]; iv.forEach((i, j) => v[mod(c.root + i)] = j === 0 ? 1.15 : j === 3 ? 0.55 : 1); return v; });
  const em = []; // emisiones por tiempo
  for (let b = 0; b < totalBeats; b++) {
    const t0 = tempo.offsetSec + b * spb, f0 = Math.max(0, Math.floor(t0 * fps)), f1 = Math.min(an.frames, Math.floor((t0 + spb) * fps));
    const ch = new Float32Array(12), bs = new Float32Array(12);
    for (let f = f0; f < f1; f++) for (let p = 0; p < 12; p++) { ch[p] += an.chroma[f * 12 + p]; bs[p] += an.bassChroma[f * 12 + p]; }
    let n = 0; for (const v of ch) n += v * v; n = Math.sqrt(n) || 1;
    let bn = 0; for (const v of bs) bn = Math.max(bn, v); bn = bn || 1;
    const sil = n < 1e-3;
    em.push(cands.map((c, i) => {
      if (sil) return 0;
      let s = 0, tn = 0; for (let p = 0; p < 12; p++) { s += ch[p] / n * tmpl[i][p]; tn += tmpl[i][p] ** 2; }
      s /= Math.sqrt(tn);
      s += 0.18 * bs[c.root] / bn;
      if (isDia(c)) s += 0.08;
      if (c.q === '7' && !(dia.find(d => d.deg === 5)?.root === c.root)) s -= 0.05;
      return s;
    }));
  }
  // Viterbi: cambiar de acorde cuesta; cambiar en tiempo 1 (o 3 en 4/4) cuesta menos
  const K = cands.length, B = em.length;
  if (!B) return [];
  let score = em[0].slice(), back = [];
  for (let b = 1; b < B; b++) {
    const pos = b % tempo.beatsPerBar, strong = pos === 0 ? 0.12 : (tempo.beatsPerBar === 4 && pos === 2 ? 0.22 : 0.4);
    let bi = 0; for (let i = 1; i < K; i++) if (score[i] > score[bi]) bi = i;
    const ns = new Array(K), bk = new Int16Array(K);
    for (let i = 0; i < K; i++) {
      const stay = score[i], sw = score[bi] - strong;
      if (stay >= sw) { ns[i] = stay + em[b][i]; bk[i] = i; } else { ns[i] = sw + em[b][i]; bk[i] = bi; }
    }
    score = ns; back.push(bk);
  }
  let i = 0; for (let k = 1; k < K; k++) if (score[k] > score[i]) i = k;
  const path = new Array(B); path[B - 1] = i;
  for (let b = B - 1; b > 0; b--) { i = back[b - 1][i]; path[b - 1] = i; }
  const out = [];
  for (let b = 0; b < B; b++) { const c = cands[path[b]]; const last = out[out.length - 1]; if (!last || last.root !== c.root || last.q !== c.q) out.push({ beat: b, root: c.root, q: c.q }); }
  return out;
}

// Afina el tempo y la fase usando los ataques de las notas (más preciso que solo el audio).
// onsets: [{t (seg), w (peso)}]. Devuelve {bpm, offsetSec} con offset en un tiempo (no necesariamente el 1).
export function refineGrid(onsets, bpm0, off0) {
  let best = { s: -1e9, bpm: bpm0, off: off0 };
  for (let bpm = bpm0 * 0.97; bpm <= bpm0 * 1.03; bpm += 0.05) {
    const spb = 60 / bpm;
    for (let ph = 0; ph < spb; ph += 0.004) {
      let s = 0;
      for (const o of onsets) { const x = (o.t - ph) / spb; s += o.w * (Math.cos(2 * Math.PI * x) + 0.6 * Math.cos(4 * Math.PI * x)); }
      // un poquito de preferencia por el tempo original
      s -= Math.abs(bpm - bpm0) * 0.004 * onsets.length / 10;
      if (s > best.s) best = { s, bpm, off: ph };
    }
  }
  return { bpm: Math.round(best.bpm * 10) / 10, offsetSec: best.off };
}
export function fluxPeaks(an, max = 600) {
  const env = an.flux, n = env.length, out = [];
  let mean = 0; for (const v of env) mean += v; mean /= n || 1;
  for (let i = 2; i < n - 2; i++) if (env[i] > mean * 1.6 && env[i] >= env[i - 1] && env[i] >= env[i + 1] && env[i] >= env[i - 2] && env[i] >= env[i + 2]) out.push({ t: i / an.fps, w: Math.min(2, env[i] / mean) * 0.25 });
  return out.slice(0, max * 4);
}
// Qué tiempo del compás es el 1: donde pegan más los graves
export function pickDownbeat(an, bpm, beatOff, beatsPerBar) {
  const spb = 60 / bpm, low = an.lowFlux; let best = 0, bv = -1;
  for (let k = 0; k < beatsPerBar; k++) {
    let s = 0, c = 0;
    for (let t = beatOff + k * spb; t * an.fps < low.length; t += spb * beatsPerBar) { const i = Math.round(t * an.fps); s += (low[i] || 0) + 0.5 * (low[i + 1] || 0) + 0.5 * (low[i - 1] || 0); c++; }
    s /= c || 1; if (s > bv) { bv = s; best = k; }
  }
  return beatOff + best * spb;
}
