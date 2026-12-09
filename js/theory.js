// Teoría musical básica: nombres de notas, escalas y acordes.
export const NOTE_ES = ['Do', 'Do#', 'Re', 'Mib', 'Mi', 'Fa', 'Fa#', 'Sol', 'Lab', 'La', 'Sib', 'Si'];
export const NOTE_EN = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
export const MAJOR = [0, 2, 4, 5, 7, 9, 11];
export const MINOR = [0, 2, 3, 5, 7, 8, 10]; // menor natural (la 7 sube a sensible en el V)

export const QUALITIES = {
  '':     { name: '',     iv: [0, 4, 7] },
  'm':    { name: 'm',    iv: [0, 3, 7] },
  '7':    { name: '7',    iv: [0, 4, 7, 10] },
  'maj7': { name: 'maj7', iv: [0, 4, 7, 11] },
  'm7':   { name: 'm7',   iv: [0, 3, 7, 10] },
  'sus2': { name: 'sus2', iv: [0, 2, 7] },
  'sus4': { name: 'sus4', iv: [0, 5, 7] },
  'dim':  { name: 'dim',  iv: [0, 3, 6] },
  'add9': { name: 'add9', iv: [0, 4, 7, 14] },
  '6':    { name: '6',    iv: [0, 4, 7, 9] },
};

export const mod = (n, m = 12) => ((n % m) + m) % m;
export const noteName = (midi, es = true) => (es ? NOTE_ES : NOTE_EN)[mod(midi)] + (Math.floor(midi / 12) - 1);
export const chordName = (c, es = true) => c ? (es ? NOTE_ES : NOTE_EN)[mod(c.root)] + (QUALITIES[c.q]?.name ?? c.q) : '—';
export const keyName = (k, es = true) => (es ? NOTE_ES : NOTE_EN)[mod(k.tonic)] + (k.mode === 'minor' ? (es ? ' menor' : 'm') : (es ? ' mayor' : ''));
export const chordPcs = c => QUALITIES[c.q].iv.map(i => mod(c.root + i));
export const scaleOf = k => (k.mode === 'minor' ? MINOR : MAJOR).map(i => mod(k.tonic + i));

// Acordes diatónicos de la tonalidad (con el V mayor en menor, como se toca en bolero y ranchera).
export function diatonicChords(k) {
  if (k.mode === 'minor') {
    const t = k.tonic;
    return [
      { root: t, q: 'm', deg: 1 }, { root: t + 2, q: 'dim', deg: 2 }, { root: t + 3, q: '', deg: 3 },
      { root: t + 5, q: 'm', deg: 4 }, { root: t + 7, q: '7', deg: 5 }, { root: t + 8, q: '', deg: 6 },
      { root: t + 10, q: '', deg: 7 },
    ].map(c => ({ ...c, root: mod(c.root) }));
  }
  const t = k.tonic;
  return [
    { root: t, q: '', deg: 1 }, { root: t + 2, q: 'm', deg: 2 }, { root: t + 4, q: 'm', deg: 3 },
    { root: t + 5, q: '', deg: 4 }, { root: t + 7, q: '7', deg: 5 }, { root: t + 9, q: 'm', deg: 6 },
    { root: t + 11, q: 'dim', deg: 7 },
  ].map(c => ({ ...c, root: mod(c.root) }));
}

// Nota diatónica a "steps" grados de distancia (negativo = abajo), dentro de la escala.
export function diatonicShift(midi, steps, k) {
  const sc = scaleOf(k);
  const notes = [];
  for (let n = 0; n < 128; n++) if (sc.includes(mod(n))) notes.push(n);
  let i = notes.length - 1;
  while (i > 0 && notes[i] > midi) i--;
  const extra = midi - notes[i]; // si la nota no es de la escala, conserva la alteración
  const j = Math.max(0, Math.min(notes.length - 1, i + steps));
  return notes[j] + extra;
}

// Voz de armonía (tercera abajo) que suene dentro del acorde si se puede.
export function harmonyBelow(midi, chord, k) {
  const pcs = chord ? chordPcs(chord) : null;
  for (const cand of [midi - 3, midi - 4, midi - 5, midi - 2, midi - 6]) {
    if (pcs && pcs.includes(mod(cand)) && scaleOf(k).concat(pcs).includes(mod(cand))) return cand;
  }
  return diatonicShift(midi, -2, k);
}

// Voicing de acorde cerca de un centro, con conducción de voces simple.
export function voicing(chord, center = 60, prev = null, size = 4) {
  const pcs = QUALITIES[chord.q].iv.map(i => mod(chord.root + i));
  const uniq = [...new Set(pcs)];
  const cands = [];
  for (let base = center - 7; base <= center + 5; base++) {
    // construye una voz cerrada empezando en una inversión que caiga cerca del centro
    if (!uniq.includes(mod(base))) continue;
    const v = [base];
    let i = uniq.indexOf(mod(base));
    while (v.length < size) {
      i = (i + 1) % uniq.length;
      let n = v[v.length - 1] + 1;
      while (mod(n) !== uniq[i]) n++;
      v.push(n);
    }
    cands.push(v);
  }
  if (!cands.length) return [center];
  const score = v => {
    const mean = v.reduce((a, b) => a + b, 0) / v.length;
    let s = Math.abs(mean - center) * 0.6;
    if (prev) s += v.reduce((a, n, j) => a + Math.abs(n - (prev[j] ?? prev[prev.length - 1])), 0) * 0.35;
    return s;
  };
  cands.sort((a, b) => score(a) - score(b));
  return cands[0];
}

export const bassNote = (pc, low = 36, high = 50) => { let n = low + mod(pc - low); if (n > high) n -= 12; return n; };
export const nearestPc = (pc, around) => { let n = around - 6 + mod(pc - (around - 6)); return n; };
