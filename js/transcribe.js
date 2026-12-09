// Audio -> notas con Basic Pitch (Spotify, Apache-2.0) corriendo en el navegador.
// Luego un "seguidor de melodía" escoge una sola línea (la voz principal).
import { yieldUI } from './dsp.js';

let BP = null, basicPitch = null;
async function load(onMsg) {
  if (basicPitch) return;
  onMsg?.('Cargando el modelo para sacar notas…');
  BP = await import(new URL('../vendor/basicpitch.min.mjs', import.meta.url).href);
  const tf = BP.tf;
  await pickBackend(tf, false);
  basicPitch = new BP.BasicPitch(new URL('../vendor/basic-pitch/model.json', import.meta.url).href);
}

async function pickBackend(tf, forceCpu) {
  let ok = false;
  if (!forceCpu) {
    try {
      ok = await tf.setBackend('webgl'); await tf.ready();
      // en algunos celulares la GPU solo tiene precisión de 16 bits y el modelo saca puro cero: mejor CPU
      if (ok && !tf.env().getBool('WEBGL_RENDER_FLOAT32_ENABLED')) ok = false;
    } catch (e) { console.warn('webgl', e); ok = false; }
  }
  if (!ok) { await tf.setBackend('cpu'); await tf.ready(); }
  return tf.getBackend();
}
export async function useCpu() { if (BP) await pickBackend(BP.tf, true); }
export const backend = () => BP?.tf?.getBackend();

const FPS = 22050 / 256, N_WIN = 172, WIN_OFF = (256 / 22050) * (N_WIN - (22050 * 2 - 256) / 256) + 0.0018;
export const frameToTime = f => f * 256 / 22050 - WIN_OFF * Math.floor(f / N_WIN);

// mono22: Float32Array a 22050 Hz. Devuelve {frames, onsets} (filas de 88 notas, 86 por segundo).
// Corre el modelo ventana por ventana y libera la memoria de cada una (en el cel eso importa mucho).
const N_SAMP = 22050 * 2 - 256, OVL = 30 * 256, HOP = N_SAMP - OVL, HALF = 15;
export async function runModel(mono22, onP, onMsg, signal) {
  await load(onMsg);
  onMsg?.('Escuchando la canción nota por nota…');
  const tf = BP.tf, model = await basicPitch.model;
  const total = Math.floor(mono22.length * (Math.floor(22050 / 256) / 22050));
  const padded = new Float32Array(mono22.length + OVL / 2 + N_SAMP);
  padded.set(mono22, OVL / 2);
  const nWin = Math.max(1, Math.ceil((mono22.length + OVL / 2) / HOP));
  const fbuf = new Float32Array(total * 88), obuf = new Float32Array(total * 88);
  let done = 0;
  for (let i = 0; i < nWin && done < total; i++) {
    if (signal?.aborted) throw new DOMException('cancelado', 'AbortError');
    const win = padded.subarray(i * HOP, i * HOP + N_SAMP);
    const [fr, on] = tf.tidy(() => {
      const x = tf.tensor(win, [1, N_SAMP, 1]);
      const r = model.execute(x, ['Identity_1', 'Identity_2']);
      return r.map(t => { const s = t.slice([0, HALF, 0], [-1, t.shape[1] - 2 * HALF, -1]); return s.reshape([s.shape[1], s.shape[2]]); });
    });
    const [fd, od] = await Promise.all([fr.data(), on.data()]);
    const rows = Math.min(fr.shape[0], total - done);
    fbuf.set(fd.subarray(0, rows * 88), done * 88); obuf.set(od.subarray(0, rows * 88), done * 88);
    fr.dispose(); on.dispose();
    done += rows;
    onP?.(Math.min(1, (i + 1) / nWin));
    if (i % 4 === 3) await yieldUI();
  }
  const frames = [], onsets = [];
  for (let t = 0; t < done; t++) { frames.push(fbuf.subarray(t * 88, t * 88 + 88)); onsets.push(obuf.subarray(t * 88, t * 88 + 88)); }
  return { frames, onsets };
}

// Todas las notas (polifónico): útil para piano o guitarra solos.
export function polyNotes(out, opts = {}) {
  const ev = BP.outputToNotesPoly(out.frames.map(r => Array.from(r)), out.onsets.map(r => Array.from(r)), opts.onset ?? 0.5, opts.frame ?? 0.3, opts.minLen ?? 11, true, null, null, false);
  return ev.map(n => ({
    time: frameToTime(n.startFrame), dur: frameToTime(n.startFrame + n.durationFrames) - frameToTime(n.startFrame),
    p: n.pitchMidi, v: Math.round(40 + 80 * Math.min(1, n.amplitude)),
  })).sort((a, b) => a.time - b.time || b.p - a.p);
}

// Melodía (una sola línea) con Viterbi: premia notas fuertes y castiga saltos raros.
export async function melodyNotes(out, opts = {}) {
  const { frames, onsets } = out, T = frames.length;
  const lo = opts.lo ?? 43, hi = opts.hi ?? 88;              // Sol2 a Mi6: rango de voces e instrumentos de melodía
  const R = hi - lo + 1, S = R + 1;                           // estado 0 = silencio
  const thr = opts.threshold ?? 0.28, lam = opts.jump ?? 0.18, chg = 1.1, sil = 1.6;
  const lThr = Math.log(thr);
  let prev = new Float32Array(S), cur = new Float32Array(S);
  const back = new Uint8Array(T * S);
  const emit = (t, s) => {
    if (s === 0) return lThr;
    const a = frames[t][s - 1 + lo - 21] ?? 0;
    return Math.log(Math.max(a, 1e-4));
  };
  for (let s = 0; s < S; s++) prev[s] = emit(0, s);
  for (let t = 1; t < T; t++) {
    for (let s = 0; s < S; s++) {
      let best = prev[s], arg = s;
      if (s === 0) {
        for (let q = 1; q < S; q++) { const v = prev[q] - sil; if (v > best) { best = v; arg = q; } }
      } else {
        const v0 = prev[0] - sil; if (v0 > best) { best = v0; arg = 0; }
        const qa = Math.max(1, s - 12), qb = Math.min(S - 1, s + 12);
        for (let q = qa; q <= qb; q++) { if (q === s) continue; const v = prev[q] - chg - lam * Math.abs(q - s); if (v > best) { best = v; arg = q; } }
      }
      cur[s] = best + emit(t, s); back[t * S + s] = arg;
    }
    const tmp = prev; prev = cur; cur = tmp;
    if (t % 2000 === 0) await yieldUI();
  }
  let s = 0; for (let q = 1; q < S; q++) if (prev[q] > prev[s]) s = q;
  const path = new Uint8Array(T);
  for (let t = T - 1; t >= 0; t--) { path[t] = s; s = back[t * S + s]; }
  // segmentos -> notas, partiendo en ataques (sílabas repetidas en la misma nota)
  const notes = [], minF = opts.minFrames ?? 7;
  let t = 0;
  while (t < T) {
    if (!path[t]) { t++; continue; }
    const st = path[t]; let e = t;
    while (e < T && path[e] === st) e++;
    const p = st - 1 + lo, bin = p - 21;
    let segStart = t;
    for (let k = t + minF; k < e - minF; k++) {
      const o = onsets[k][bin];
      if (o < 0.6 || o < onsets[k - 1][bin] || o < onsets[k + 1][bin]) continue;
      let lo4 = 1; for (let j = k - 5; j < k; j++) lo4 = Math.min(lo4, onsets[j][bin]);
      if (o - lo4 > 0.4) { pushNote(segStart, k); segStart = k; k += minF - 1; }
    }
    pushNote(segStart, e);
    t = e;
    function pushNote(a, b) {
      if (b - a < minF) return;
      let m = 0; for (let k = a; k < b; k++) m += frames[k][bin]; m /= (b - a);
      notes.push({ time: frameToTime(a), dur: frameToTime(b) - frameToTime(a), p, v: Math.round(Math.min(127, 45 + 85 * m)) });
    }
  }
  // pedacitos de una nota larga que el modelo partió (vibrato, golpes de fondo): se pegan
  const res = [];
  for (const n of notes) {
    const l = res[res.length - 1];
    if (l && l.p === n.p && n.time - (l.time + l.dur) < 0.035 && l.dur > 0.5 && n.dur < 0.3) l.dur = n.time + n.dur - l.time;
    else res.push(n);
  }
  return res;
}
