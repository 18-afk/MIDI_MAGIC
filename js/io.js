// Exportar e importar: MIDI (con tempo), WAV y MP3.
import { INSTRUMENTS, DR } from './engine.js';

let MidiLib = null;
async function midiLib() { if (!MidiLib) MidiLib = (await import(new URL('../vendor/tonejs-midi.min.mjs', import.meta.url).href)).Midi; return MidiLib; }

const GM = { piano: 0, trumpet: 56, trumpets: 56, horn: 60, trombone: 57, brass: 61, sax: 65, violins: 48, cellos: 48, nylon: 24, vihuela: 24, guitarron: 32, bass: 33, upright: 32, pad: 89, choir: 52, accordion: 21 };

export async function exportMidi(song, onlyTracks = null) {
  const Midi = await midiLib();
  const m = new Midi();
  m.header.setTempo(song.bpm);
  m.header.timeSignatures.push({ ticks: 0, timeSignature: [song.beatsPerBar || 4, 4] });
  m.header.name = song.name || 'MIDI Magic';
  const spb = 60 / song.bpm;
  let ch = 0;
  for (const t of song.tracks) {
    if (onlyTracks && !onlyTracks.includes(t.id)) continue;
    if (!t.notes.length) continue;
    const tr = m.addTrack(); tr.name = t.name;
    if (t.inst === 'drums') tr.channel = 9;
    else { if (ch === 9) ch++; tr.channel = ch++ % 16; tr.instrument.number = GM[t.inst] ?? 0; }
    for (const n of t.notes) {
      const p = t.inst === 'drums' ? n.p : n.p + (song.transpose || 0);
      if (p < 0 || p > 127) continue;
      tr.addNote({ midi: p, time: n.t * spb, duration: Math.max(0.01, n.d * spb), velocity: Math.max(0.05, Math.min(1, (n.v ?? 90) / 127)) });
    }
  }
  return new Blob([m.toArray()], { type: 'audio/midi' });
}

export async function importMidi(file) {
  const Midi = await midiLib();
  const m = new Midi(await file.arrayBuffer());
  const bpm = Math.round((m.header.tempos[0]?.bpm || 120) * 10) / 10;
  const ts = m.header.timeSignatures[0]?.timeSignature || [4, 4];
  const ppq = m.header.ppq;
  const tracks = [];
  m.tracks.forEach((t, i) => {
    if (!t.notes.length) return;
    const drums = t.channel === 9;
    const fam = t.instrument.number;
    const inst = drums ? 'drums' : fam >= 56 && fam <= 58 ? 'trumpet' : fam >= 40 && fam <= 51 ? 'violins' : fam >= 64 && fam <= 71 ? 'sax' : fam >= 24 && fam <= 31 ? 'nylon' : fam >= 32 && fam <= 39 ? 'bass' : 'piano';
    tracks.push({ id: 'm' + i, name: t.name || (drums ? 'Batería' : 'Pista ' + (i + 1)), inst, vol: 0.8, pan: 0, role: tracks.length ? 'arr' : 'melody',
      notes: t.notes.map(n => ({ t: n.ticks / ppq, d: Math.max(0.05, n.durationTicks / ppq), p: n.midi, v: Math.round(n.velocity * 127) })) });
  });
  return { bpm, beatsPerBar: ts[0] === 3 || ts[0] === 6 ? 3 : 4, tracks, name: (m.header.name || file.name.replace(/\.midi?$/i, '')) };
}

export function wavBlob(buf) {
  const ch = Math.min(2, buf.numberOfChannels), sr = buf.sampleRate, len = buf.length;
  const data = new DataView(new ArrayBuffer(44 + len * ch * 2));
  const w = (o, s) => { for (let i = 0; i < s.length; i++) data.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); data.setUint32(4, 36 + len * ch * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, ch, true); data.setUint32(24, sr, true);
  data.setUint32(28, sr * ch * 2, true); data.setUint16(32, ch * 2, true); data.setUint16(34, 16, true); w(36, 'data'); data.setUint32(40, len * ch * 2, true);
  const chans = Array.from({ length: ch }, (_, i) => buf.getChannelData(i));
  let o = 44;
  for (let i = 0; i < len; i++) for (let c = 0; c < ch; c++) { const s = Math.max(-1, Math.min(1, chans[c][i])); data.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true); o += 2; }
  return new Blob([data], { type: 'audio/wav' });
}

function loadScript(src) { return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('No pude cargar ' + src)); document.head.appendChild(s); }); }
export async function mp3Blob(buf, onP) {
  if (!window.lamejs) await loadScript(new URL('../vendor/lame.min.js', import.meta.url).href);
  const sr = buf.sampleRate, L = buf.getChannelData(0), R = buf.numberOfChannels > 1 ? buf.getChannelData(1) : L;
  const enc = new window.lamejs.Mp3Encoder(2, sr, 192), out = [], blk = 1152 * 20;
  const toI16 = (a, s, e) => { const r = new Int16Array(e - s); for (let i = s; i < e; i++) { const v = Math.max(-1, Math.min(1, a[i])); r[i - s] = v < 0 ? v * 0x8000 : v * 0x7fff; } return r; };
  for (let i = 0; i < L.length; i += blk) {
    const e = Math.min(L.length, i + blk), d = enc.encodeBuffer(toI16(L, i, e), toI16(R, i, e)); if (d.length) out.push(new Uint8Array(d));
    if ((i / blk) % 20 === 0) { onP?.(i / L.length); await new Promise(r => setTimeout(r, 0)); }
  }
  const f = enc.flush(); if (f.length) out.push(new Uint8Array(f));
  return new Blob(out, { type: 'audio/mpeg' });
}

export function download(blob, name) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 20000);
}
