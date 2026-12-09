// Arreglista: con la melodía, los acordes y el tono arma las pistas de cada estilo.
import { mod, chordPcs, voicing, bassNote, harmonyBelow, scaleOf, diatonicChords, QUALITIES } from './theory.js';
import { DR } from './engine.js';

export const STYLES = {
  balada:    { name: 'Balada romántica', desc: 'Piano de cola tipo Luis Miguel, cuerdas, bajo y batería suave.', meter: 4 },
  bolero:    { name: 'Bolero', desc: 'Piano y cuerdas de Romance, requinto, guitarra, bongós, maracas y güiro.', meter: 4 },
  mariachi:  { name: 'Mariachi', desc: 'Trompetas a dos voces, violines, vihuela y guitarrón. En 3/4 sale ranchera valseada.', meter: 3 },
  pop:       { name: 'Pop', desc: 'Batería, bajo, piano rítmico y pad.', meter: 4 },
  cristiano: { name: 'Cristiano / alabanza', desc: 'Pad, piano en arpegios, bajo largo y batería que va creciendo. Coro al final.', meter: 4 },
};

// azar con semilla para que el mismo arreglo salga igual cada vez
function rng(seed) { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }

export function chordAtFn(chords) {
  const cs = [...chords].sort((a, b) => a.beat - b.beat);
  return beat => { let c = cs[0] || { root: 0, q: '' }; for (const x of cs) { if (x.beat <= beat + 1e-6) c = x; else break; } return c; };
}
function nextChordChange(chords, beat) { for (const c of [...chords].sort((a, b) => a.beat - b.beat)) if (c.beat > beat + 1e-6) return c.beat; return Infinity; }

// Huecos donde la melodía descansa (para respuestas y adornos)
export function melodyGaps(notes, totalBeats, minLen = 2) {
  const ns = [...notes].sort((a, b) => a.t - b.t), gaps = [];
  let end = 0;
  for (const n of ns) { if (n.t - end >= minLen) gaps.push({ s: end, e: n.t }); end = Math.max(end, n.t + n.d); }
  if (totalBeats - end >= minLen) gaps.push({ s: end, e: totalBeats });
  return gaps;
}

// Armoniza una melodía (cuando no hay audio o los acordes salieron mal)
export function harmonize(notes, key, beatsPerBar, totalBeats, perHalf = false) {
  const dia = diatonicChords(key), out = [];
  const step = perHalf && beatsPerBar === 4 ? 2 : beatsPerBar;
  const prior = { 1: 0.35, 4: 0.25, 5: 0.3, 6: 0.15, 2: 0.1, 3: 0.02, 7: -0.3 };
  let prev = null;
  for (let s = 0; s < totalBeats; s += step) {
    const w = new Float32Array(12);
    for (const n of notes) {
      const a = Math.max(s, n.t), b = Math.min(s + step, n.t + n.d);
      if (b > a) { const strong = Math.abs(n.t - s) < 0.01 ? 1.6 : (mod(n.t, 1) < 0.01 ? 1.15 : 0.8); w[mod(n.p)] += (b - a) * strong; }
    }
    const tot = w.reduce((x, y) => x + y, 0);
    let best = null;
    for (const c of dia) {
      const pcs = chordPcs(c);
      let sc = tot ? pcs.reduce((x, pc) => x + w[pc], 0) / tot : 0;
      sc += prior[c.deg] || 0;
      if (prev && prev.deg === c.deg) sc += tot ? 0.12 : 0.6; // sin melodía, se queda
      if (s === 0 && c.deg === 1) sc += 0.4;
      if (s + step >= totalBeats - 0.01 && c.deg === 1) sc += 0.5; // cierra en el I
      if (!best || sc > best.sc) best = { ...c, sc };
    }
    if (!prev || prev.root !== best.root || prev.q !== best.q) out.push({ beat: s, root: best.root, q: best.q });
    prev = best;
  }
  return out;
}

export function arrange(song, style, opts = {}) {
  const R = rng(opts.seed ?? 7);
  const bpb = song.beatsPerBar || 4, key = song.key;
  const mel = (song.tracks.find(t => t.role === 'melody')?.notes || []);
  const melEnd = mel.reduce((e, n) => Math.max(e, n.t + n.d), 0);
  const totalBeats = Math.max(bpb * 4, Math.ceil((melEnd + 0.01) / bpb) * bpb + bpb);
  const chords = song.chords?.length ? song.chords : harmonize(mel, key, bpb, totalBeats);
  const chordAt = chordAtFn(chords);
  const bars = totalBeats / bpb;
  const melStartBar = mel.length ? Math.floor(Math.min(...mel.map(n => n.t)) / bpb) : 0;
  const tracks = [];
  const T = (id, name, inst, extra = {}) => { const t = { id, name, inst, notes: [], vol: 0.8, pan: 0, role: 'arr', ...extra }; tracks.push(t); return t; };
  const hum = (ms = 8) => (R() * 2 - 1) * ms / 1000;
  const vel = (v, j = 8) => Math.max(20, Math.min(127, Math.round(v + (R() * 2 - 1) * j)));
  const add = (tr, t, d, p, v, h = hum()) => { if (t < totalBeats && d > 0.02) tr.notes.push({ t, d, p, v: vel(v), h }); };
  const strum = (tr, notes, t, d, v, up = false, spread = 0.014) => {
    const ns = up ? [...notes].reverse() : notes; const h0 = hum(6);
    ns.forEach((p, i) => tr.notes.push({ t, d, p, v: vel(v - (up ? 8 : 0) - i * 2, 5), h: h0 + i * spread }));
  };
  const phraseOf = bar => Math.floor((bar - melStartBar) / 8); // frase de 8 compases desde que entra la voz
  const isPhraseStart = bar => bar >= melStartBar && (bar - melStartBar) % 8 === 0;
  const isPhraseEnd = bar => bar >= melStartBar && (bar - melStartBar) % 8 === 7;
  const untilChange = b => Math.min(nextChordChange(chords, b), Math.floor(b / bpb + 1) * bpb) - b;
  const intensity = bar => { // 0 intro, 1 verso, 2 coro / final
    if (bar < melStartBar) return 0;
    const ph = phraseOf(bar), last = bars - bar <= 9;
    return last ? 2 : ph === 0 ? 1 : ph % 2 === 1 ? 2 : 1;
  };
  const gaps = melodyGaps(mel, totalBeats, 1.5);

  // ---------- piezas comunes ----------
  function pianoArp(tr, { center = 62, vel: v0 = 70, pattern, startBar = 0 } = {}) {
    let prev = null;
    for (let bar = startBar; bar < bars; bar++) {
      const b0 = bar * bpb;
      const pat = pattern || (bpb === 3 ? [[0, 'b'], [0.5, '5'], [1, 0], [1.5, 1], [2, 2], [2.5, 1]] : [[0, 'b'], [0.5, '5'], [1, '8'], [1.5, 0], [2, 1], [2.5, 2], [3, 3], [3.5, 1]]);
      for (const [o, what] of pat) {
        const t = b0 + o, c = chordAt(t), v = voicing(c, center, prev, 4); prev = v;
        const sus = Math.min(untilChange(t), 2.5);
        const bass = bassNote(c.root, 36, 47);
        let p;
        if (what === 'b') p = bass; else if (what === '5') p = bass + 7; else if (what === '8') p = bass + 12;
        else p = v[Math.min(v.length - 1, what)];
        const acc = o === 0 ? 10 : (o % 1 === 0 ? 3 : -4);
        add(tr, t, sus, p, v0 + acc + (intensity(bar) - 1) * 8);
      }
    }
  }
  function stringsPad(tr, { center = 72, v0 = 58, size = 3, from = 0 } = {}) {
    let prev = null;
    for (const [i, c] of chords.entries()) {
      const s = Math.max(c.beat, from * bpb), e = Math.min(chords[i + 1]?.beat ?? totalBeats, totalBeats);
      if (e - s < 0.5) continue;
      const v = voicing(c, center, prev, size); prev = v;
      const bar = Math.floor(s / bpb);
      v.forEach(p => add(tr, s, e - s, p, v0 + intensity(bar) * 9, 0.01));
    }
  }
  function cellosLong(tr, from = 0) {
    for (const [i, c] of chords.entries()) {
      const s = Math.max(c.beat, from * bpb), e = Math.min(chords[i + 1]?.beat ?? totalBeats, totalBeats);
      if (e - s < 0.5) continue;
      add(tr, s, e - s, bassNote(c.root, 43, 54), 56 + intensity(Math.floor(s / bpb)) * 8);
    }
  }
  function bassLine(tr, pattern, { low = 31, high = 45, v0 = 82, from = 0 } = {}) {
    for (let bar = from; bar < bars; bar++) {
      const b0 = bar * bpb;
      for (const [o, d, kind] of pattern) {
        const t = b0 + o; if (t >= totalBeats) continue;
        const c = chordAt(t), root = bassNote(c.root, low, high);
        let p = root;
        if (kind === '5') p = root + 7 > high + 2 ? root - 5 : root + 7;
        if (kind === '8') p = root + 12;
        if (kind === 'ap') { // nota de paso hacia el siguiente acorde
          const nc = chordAt(t + 1); const target = bassNote(nc.root, low, high);
          if (nc === c) continue;
          p = target + (target > root ? -1 : 1) * (scaleOf(key).includes(mod(target - 2)) ? 2 : 1);
        }
        add(tr, t, Math.min(d, untilChange(t) + (kind === 'ap' ? 1 : 0)), p, v0 + (o === 0 ? 6 : 0));
      }
    }
  }
  function answers(trs, gapsList, { center = 72, v0 = 84, thirds = true, style = 'fanfare', minGap = 2 } = {}) {
    for (const g of gapsList) {
      const s = Math.ceil((g.s + 0.25) * 2) / 2, e = g.e - 0.5;
      if (e - s < minGap - 0.5) continue;
      const c = chordAt(s), pcs = chordPcs(c);
      // tonos del acorde cerca del centro, subiendo
      const tones = []; for (let p = center - 7; p <= center + 9; p++) if (pcs.includes(mod(p))) tones.push(p);
      let line;
      if (style === 'fanfare') line = [[0, 0.5, tones[0]], [0.5, 0.5, tones[1]], [1, 0.5, tones[2]], [1.5, Math.min(1.5, e - s - 1.5), tones[3] ?? tones[2] + 12]];
      else { // corrida que baja por la escala (requinto)
        const sc = scaleOf(key); const top = tones[tones.length - 2] ?? center + 5; const run = [];
        for (let p = top; run.length < 7; p--) if (sc.includes(mod(p))) run.push(p);
        const last = tones.find(x => x <= run[run.length - 1] + 2 && x >= run[run.length - 1] - 2) ?? run[run.length - 1];
        line = run.map((p, i) => [i * 0.5 / (style === 'run3' ? 1.5 : 1), 0.33, p]); line.push([line.length * 0.5 / (style === 'run3' ? 1.5 : 1), 1, last]);
      }
      for (const [o, d, p] of line) {
        if (s + o >= e || p == null) continue;
        add(trs[0], s + o, Math.min(d, e - s - o + 0.4), p, v0 + (o === 0 ? 6 : 0));
        if (thirds && trs[1]) add(trs[1], s + o, Math.min(d, e - s - o + 0.4), harmonyBelow(p, c, key), v0 - 6);
      }
    }
  }
  function drumFill(tr, b0, len = 1, v = 80) {
    const toms = [DR.tomH, DR.tomH, DR.tomM, DR.tomM, DR.tomL, DR.tomL, DR.snare, DR.snare];
    const n = len * 4; for (let i = 0; i < n; i++) add(tr, b0 + i * 0.25, 0.25, toms[Math.floor(i * toms.length / n)], v - 10 + i * 3, hum(4));
  }

  // ---------- estilos ----------
  if (style === 'balada') {
    const pno = T('piano', 'Piano de cola', 'piano', { vol: 0.85 });
    pianoArp(pno, { center: 64, vel: 64 });
    // adornos del piano en los huecos largos
    answers([pno], gaps.filter(g => g.e - g.s >= 3), { center: 79, v0: 60, thirds: false, style: 'run' });
    const vln = T('violines', 'Violines', 'violins', { vol: 0.6, pan: -0.25 });
    stringsPad(vln, { center: 74, v0: 50, from: melStartBar });
    const vc = T('chelos', 'Chelos', 'cellos', { vol: 0.55, pan: 0.25 });
    cellosLong(vc, melStartBar);
    const bs = T('bajo', 'Bajo', 'bass', { vol: 0.75 });
    bassLine(bs, bpb === 3 ? [[0, 2, 'r'], [2, 1, '5']] : [[0, 1.5, 'r'], [2, 1, '5'], [3.5, 0.5, 'ap']], { from: melStartBar });
    const dr = T('bateria', 'Batería', 'drums', { vol: 0.55 });
    for (let bar = melStartBar; bar < bars; bar++) {
      const b0 = bar * bpb, it = intensity(bar);
      if (isPhraseStart(bar) && bar > melStartBar) add(dr, b0, 1, DR.crash, 70);
      add(dr, b0, 0.5, DR.kick, 78);
      if (bpb === 4) { add(dr, b0 + 2.5, 0.5, DR.kick, 62); add(dr, b0 + 1, 0.5, it >= 2 ? DR.snare : DR.stick, it >= 2 ? 72 : 76); add(dr, b0 + 3, 0.5, it >= 2 ? DR.snare : DR.stick, it >= 2 ? 76 : 78); }
      else { add(dr, b0 + 1, 0.5, DR.stick, 64); add(dr, b0 + 2, 0.5, DR.stick, 60); }
      for (let i = 0; i < bpb * 2; i++) add(dr, b0 + i * 0.5, 0.5, DR.hat, i % 2 ? 42 : 56);
      if (isPhraseEnd(bar) && bpb === 4) { dr.notes = dr.notes.filter(n => !(n.t >= b0 + 3 && n.t < b0 + 4)); drumFill(dr, b0 + 3, 1, 70); }
    }
    if (opts.brass !== false) { // metales suaves en los huecos
      const hn = T('cornos', 'Cornos', 'horn', { vol: 0.5, pan: 0.15 });
      answers([hn], gaps.filter(g => g.e - g.s >= 4 && g.s > melStartBar * bpb), { center: 62, v0: 64, thirds: false });
    }
  }

  if (style === 'bolero') {
    const pno = T('piano', 'Piano de cola', 'piano', { vol: 0.6 });
    pianoArp(pno, { center: 67, vel: 54 });
    const req = T('requinto', 'Requinto', 'nylon', { vol: 0.8, pan: 0.2 });
    answers([req], gaps, { center: 76, v0: 80, thirds: false, style: 'run', minGap: 1.5 });
    const gt = T('guitarra', 'Guitarra (rasgueo)', 'nylon', { vol: 0.6, pan: -0.3 });
    let prev = null;
    for (let bar = 0; bar < bars; bar++) {
      const b0 = bar * bpb;
      const pat = bpb === 3 ? [[0, 'b'], [1, 'c'], [2, 'c']] : [[0, 'b'], [1, 'c'], [1.5, 'u'], [2, '5'], [3, 'c'], [3.5, 'u']];
      for (const [o, k] of pat) {
        const t = b0 + o, c = chordAt(t), root = bassNote(c.root, 40, 52);
        if (k === 'b') add(gt, t, 0.9, root, 76);
        else if (k === '5') add(gt, t, 0.9, root + 7 > 55 ? root - 5 : root + 7, 70);
        else { const v = voicing(c, 60, prev, 4); prev = v; strum(gt, v, t, 0.45, k === 'u' ? 52 : 64, k === 'u', 0.012); }
      }
    }
    const bs = T('contrabajo', 'Contrabajo', 'upright', { vol: 0.8 });
    bassLine(bs, bpb === 3 ? [[0, 1.5, 'r'], [2, 1, '5']] : [[0, 1.5, 'r'], [2, 1, '5'], [3.5, 0.5, 'ap']]);
    const vln = T('violines', 'Violines', 'violins', { vol: 0.55, pan: -0.2 });
    stringsPad(vln, { center: 74, v0: 48, from: melStartBar });
    const pc = T('percusion', 'Bongós, maracas y güiro', 'drums', { vol: 0.6, pan: 0.1 });
    const mart = [[DR.bongoH, 74], [DR.bongoH, 52], [DR.bongoH, 60], [DR.bongoH, 48], [DR.bongoH, 72], [DR.bongoH, 50], [DR.bongoL, 66], [DR.bongoL, 58]];
    for (let bar = 0; bar < bars; bar++) {
      const b0 = bar * bpb;
      for (let i = 0; i < bpb * 2; i++) {
        const [p, v] = mart[i % 8]; add(pc, b0 + i * 0.5, 0.5, p, v - 8, hum(10));
        add(pc, b0 + i * 0.5, 0.5, DR.maracas, i % 2 ? 62 : 46, hum(6));
      }
      add(pc, b0, 1, DR.guiroL, 50); if (bpb === 4) add(pc, b0 + 2, 1, DR.guiroL, 46);
      // clave de bolero (2-3) muy suave
      const cl = bar % 2 === 0 ? [1, 2] : [0, 1.5, 3];
      if (bpb === 4) for (const o of cl) add(pc, b0 + o, 0.5, DR.claves, 44);
    }
  }

  if (style === 'mariachi') {
    const fast = bpb === 4 && song.bpm >= 110;
    const gn = T('guitarron', 'Guitarrón', 'guitarron', { vol: 0.9 });
    const vh = T('vihuela', 'Vihuela', 'vihuela', { vol: 0.6, pan: 0.3 });
    const gt = T('guitarra', 'Guitarra', 'nylon', { vol: 0.55, pan: -0.3 });
    let pv = null, pg = null, alt = false, lastChord = null;
    for (let bar = 0; bar < bars; bar++) {
      const b0 = bar * bpb, c0 = chordAt(b0);
      if (c0 !== lastChord) alt = false; lastChord = c0;
      const bassP = (k, t) => { const c = chordAt(t), r = bassNote(c.root, 36, 48); return k === '5' ? (r + 7 > 50 ? r - 5 : r + 7) : r; };
      let bassPat, chordPat;
      if (bpb === 3) { bassPat = [[0, alt ? '5' : 'r']]; chordPat = [[1, 'd'], [2, 'd']]; }
      else if (fast) { bassPat = [[0, 'r'], [2, '5']]; chordPat = [[1, 'd'], [1.5, 'u'], [3, 'd'], [3.5, 'u']]; }
      else { bassPat = [[0, 'r'], [2, '5'], [3.5, 'ap']]; chordPat = [[1, 'd'], [1.5, 'u'], [2.5, 'u'], [3, 'd']]; }
      for (const [o, k] of bassPat) {
        const t = b0 + o;
        if (k === 'ap') { const nc = chordAt(t + 0.5); if (nc === chordAt(t)) continue; const tg = bassNote(nc.root, 36, 48); add(gn, t, 0.45, tg + (scaleOf(key).includes(mod(tg - 2)) ? -2 : -1), 78); continue; }
        add(gn, t, bpb === 3 ? 0.9 : 0.8, bassP(k, t), 92);
      }
      alt = !alt;
      for (const [o, k] of chordPat) {
        const t = b0 + o, c = chordAt(t);
        const v1 = voicing(c, 67, pv, 3); pv = v1; const v2 = voicing(c, 57, pg, 4); pg = v2;
        strum(vh, v1, t, 0.28, k === 'u' ? 62 : 78, k === 'u', 0.008);
        strum(gt, v2, t, 0.4, k === 'u' ? 54 : 68, k === 'u', 0.012);
      }
    }
    // Trompetas a dos voces
    const tp1 = T('trompeta1', 'Trompeta 1', 'trumpet', { vol: 0.85, pan: -0.3 });
    const tp2 = T('trompeta2', 'Trompeta 2', 'trumpet', { vol: 0.75, pan: 0.3 });
    const mode = opts.trumpets || 'both';
    const melPhrase = n => { const bar = Math.floor(n.t / bpb); return bar - melStartBar < 8 || bars - bar <= 9; };
    if (mode === 'melody' || mode === 'both') {
      for (const n of mel) {
        if (mode === 'both' && !melPhrase(n)) continue;
        let p = n.p; while (p < 60) p += 12; while (p > 82) p -= 12; // rango cómodo de trompeta
        const c = chordAt(n.t);
        add(tp1, n.t, n.d, p, Math.min(110, (n.v || 90) + 4), hum(6));
        add(tp2, n.t, n.d, harmonyBelow(p, c, key), Math.min(104, (n.v || 90) - 2), hum(6));
      }
    }
    if (mode === 'answers' || mode === 'both') {
      const g2 = mode === 'both' ? gaps.filter(g => { const bar = Math.floor(g.s / bpb); return !(bar - melStartBar < 8 || bars - bar <= 9); }) : gaps;
      answers([tp1, tp2], g2, { center: 72, v0: 92, thirds: true });
    }
    // Violines: notas largas con el acorde y respuestas cuando no están las trompetas
    const vln = T('violines', 'Violines', 'violins', { vol: 0.65, pan: -0.15 });
    stringsPad(vln, { center: 76, v0: 56, size: 2 });
  }

  if (style === 'pop') {
    const dr = T('bateria', 'Batería', 'drums', { vol: 0.75 });
    const startBar = Math.max(0, Math.min(melStartBar, 2));
    for (let bar = startBar; bar < bars; bar++) {
      const b0 = bar * bpb, it = intensity(bar);
      if ((isPhraseStart(bar) && bar > melStartBar) || bar === startBar) add(dr, b0, 1, DR.crash, 84);
      if (bpb === 4) {
        add(dr, b0, 0.5, DR.kick, 100); add(dr, b0 + 1.5, 0.5, DR.kick, 74); add(dr, b0 + 2, 0.5, DR.kick, 92);
        if (it >= 2) add(dr, b0 + 3.5, 0.5, DR.kick, 70);
        add(dr, b0 + 1, 0.5, DR.snare, 98); add(dr, b0 + 3, 0.5, DR.snare, 102);
        if (it >= 2) { add(dr, b0 + 1, 0.5, DR.clap, 70); add(dr, b0 + 3, 0.5, DR.clap, 72); }
      } else { add(dr, b0, 0.5, DR.kick, 100); add(dr, b0 + 1, 0.5, DR.snare, 80); add(dr, b0 + 2, 0.5, DR.snare, 84); }
      for (let i = 0; i < bpb * 2; i++) add(dr, b0 + i * 0.5, 0.5, it >= 2 && i % 2 === 1 ? DR.open : DR.hat, i % 2 ? 58 : 76, hum(5));
      if (isPhraseEnd(bar) && bpb === 4) { dr.notes = dr.notes.filter(n => !(n.t >= b0 + 3 && n.t < b0 + 4)); drumFill(dr, b0 + 3, 1, 86); }
    }
    const bs = T('bajo', 'Bajo', 'bass', { vol: 0.85 });
    bassLine(bs, bpb === 3 ? [[0, 1, 'r'], [1.5, 0.5, 'r'], [2, 1, '5']] : [[0, 0.5, 'r'], [0.5, 0.5, 'r'], [1.5, 0.5, 'r'], [2, 0.5, 'r'], [2.5, 0.5, '8'], [3, 0.5, 'r'], [3.5, 0.5, 'ap']], { from: startBar, v0: 84 });
    const pno = T('piano', 'Piano', 'piano', { vol: 0.65 });
    let prev = null;
    for (let bar = 0; bar < bars; bar++) {
      const b0 = bar * bpb;
      const pat = bpb === 3 ? [[0, 1], [1, 1], [2, 1]] : [[0, 1.5], [1.5, 1], [2.5, 0.5], [3, 1]];
      for (const [o, d] of pat) { const t = b0 + o, c = chordAt(t), v = voicing(c, 64, prev, 4); prev = v; v.forEach(p => add(pno, t, Math.min(d, untilChange(t)), p, o === 0 ? 74 : 62, hum(4))); add(pno, t, Math.min(d, untilChange(t)), bassNote(c.root, 40, 52), 64); }
    }
    const pad = T('pad', 'Pad', 'pad', { vol: 0.4 });
    stringsPad(pad, { center: 69, v0: 56, size: 4 });
  }

  if (style === 'cristiano') {
    const pad = T('pad', 'Pad cálido', 'pad', { vol: 0.55 });
    // colores de alabanza: add9 / sus2 en el I y IV
    const colored = chords.map(c => (c.q === '' && (mod(c.root - key.tonic) === 0 || mod(c.root - key.tonic) === 5)) ? { ...c, q: 'add9' } : c);
    let prev = null;
    for (const [i, c] of colored.entries()) {
      const s = c.beat, e = Math.min(colored[i + 1]?.beat ?? totalBeats, totalBeats); if (e - s < 0.5) continue;
      const v = voicing(c, 62, prev, 4); prev = v; v.forEach(p => add(pad, s, e - s, p, 58 + intensity(Math.floor(s / bpb)) * 8, 0.01));
    }
    const pno = T('piano', 'Piano', 'piano', { vol: 0.7 });
    pianoArp(pno, { center: 72, vel: 58, pattern: bpb === 3 ? [[0, 'b'], [0.5, 0], [1, 1], [1.5, 2], [2, 3], [2.5, 1]] : [[0, 'b'], [0.5, 0], [1, 1], [1.5, 2], [2, '8'], [2.5, 0], [3, 2], [3.5, 3]] });
    const bs = T('bajo', 'Bajo', 'bass', { vol: 0.8 });
    for (let bar = melStartBar; bar < bars; bar++) {
      const b0 = bar * bpb, it = intensity(bar);
      const pat = it >= 2 ? (bpb === 4 ? [[0, 0.5], [0.5, 0.5], [1, 0.5], [1.5, 0.5], [2, 0.5], [2.5, 0.5], [3, 0.5], [3.5, 0.5]] : [[0, 1], [1, 1], [2, 1]]) : [[0, bpb === 4 ? 2 : 3], ...(bpb === 4 ? [[2, 2]] : [])];
      for (const [o, d] of pat) { const t = b0 + o, c = chordAt(t); add(bs, t, Math.min(d, untilChange(t)), bassNote(c.root, 33, 45), it >= 2 ? 80 : 74, hum(5)); }
    }
    const dr = T('bateria', 'Batería', 'drums', { vol: 0.65 });
    for (let bar = melStartBar + 8; bar < bars; bar++) {
      const b0 = bar * bpb, it = intensity(bar), full = bar >= melStartBar + 16 && it >= 2;
      if (isPhraseStart(bar)) add(dr, b0, 1, DR.crash, full ? 86 : 70);
      if (!full) { add(dr, b0, 0.5, DR.kick, 80); if (bpb === 4) add(dr, b0 + 2, 0.5, DR.kick, 70); for (let i = 0; i < bpb; i++) add(dr, b0 + i, 1, DR.ride, 54); add(dr, b0 + bpb - 1, 1, DR.stick, 50); }
      else {
        for (let i = 0; i < bpb; i++) add(dr, b0 + i, 0.5, DR.kick, 90);
        if (bpb === 4) { add(dr, b0 + 1, 0.5, DR.snare, 96); add(dr, b0 + 3, 0.5, DR.snare, 98); }
        for (let i = 0; i < bpb * 2; i++) add(dr, b0 + i * 0.5, 0.5, DR.hat, i % 2 ? 54 : 70, hum(5));
      }
      if (isPhraseEnd(bar) && bpb === 4) { dr.notes = dr.notes.filter(n => !(n.t >= b0 + 2 && n.t < b0 + 4)); drumFill(dr, b0 + 2, 2, full ? 82 : 66); }
    }
    const str = T('cuerdas', 'Cuerdas', 'violins', { vol: 0.5, pan: -0.2 });
    stringsPad(str, { center: 76, v0: 50, size: 2, from: melStartBar + 8 });
    const ch = T('coro', 'Coro', 'choir', { vol: 0.45, pan: 0.2 });
    stringsPad(ch, { center: 67, v0: 60, size: 3, from: Math.max(melStartBar + 8, bars - 16) });
  }

  for (const t of tracks) t.notes.sort((a, b) => a.t - b.t);
  return { tracks: tracks.filter(t => t.notes.length), chords, totalBeats };
}
