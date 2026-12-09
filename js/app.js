// MIDI Magic: saca la melodía de una canción a MIDI y le arma arreglos.
import { decodeFile, resample, isolateCenter, analyze, detectTempo, detectKey, chromaTotal, detectChords, refineGrid, fluxPeaks, pickDownbeat, yieldUI } from './dsp.js';
import { runModel, melodyNotes, polyNotes, useCpu, backend } from './transcribe.js';
import { INSTRUMENTS, MELODY_INSTS, Player, loadInstrument, renderSong, songLengthBeats } from './engine.js';
import { STYLES, arrange, harmonize } from './arranger.js';
import { exportMidi, importMidi, wavBlob, mp3Blob, download } from './io.js';
import { PianoRoll } from './pianoroll.js';
import { NOTE_ES, QUALITIES, chordName, keyName, mod } from './theory.js';

const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const ls = { get: (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } }, set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} } };
const COLORS = ['#7c4dff', '#ff2d78', '#00b4d8', '#f59e0b', '#22c55e', '#ef4444', '#a855f7', '#14b8a6', '#eab308', '#3b82f6', '#ec4899', '#84cc16'];
const isPhone = matchMedia('(max-width: 720px)').matches;

let song = null;          // proyecto actual
let original = null;      // {buffer, bpm, offsetSec}
let file = null;          // archivo de audio original
let curTrackId = null;
const player = new Player();
let playhead = 0, playing = false;
const undo = [];
let abort = null;

function toast(msg, ms = 2600) { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('on'), ms); }
function fmtTime(s) { s = Math.max(0, Math.round(s)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
function newId() { return Math.random().toString(36).slice(2, 9); }
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ---------------- navegación ----------------
function go(p) {
  $$('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.p === p));
  $$('.page').forEach(s => s.classList.toggle('on', s.id === 'p-' + p));
  if (p === 'editor') { renderEditor(); requestAnimationFrame(() => roll.resize()); }
  if (p === 'arreglo') renderArr();
  ls.set('mm.page', p);
}
$('#tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) go(b.dataset.p); });

// ---------------- archivo ----------------
const drop = $('#drop');
$('#btnPick').onclick = () => $('#fileIn').click();
$('#btnMidi').onclick = () => $('#midiIn').click();
$('#fileIn').onchange = e => { if (e.target.files[0]) setFile(e.target.files[0]); e.target.value = ''; };
$('#midiIn').onchange = async e => { const f = e.target.files[0]; e.target.value = ''; if (f) openMidi(f); };
['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', e => { const f = e.dataTransfer.files[0]; if (!f) return; if (/\.midi?$/i.test(f.name)) openMidi(f); else setFile(f); });
$('#btnChange').onclick = () => { if (abort) return; $('#fileCard').hidden = true; $('#pickCard').hidden = false; };

function setFile(f) {
  file = f;
  $('#fName').textContent = f.name.replace(/\.[^.]+$/, '');
  $('#fMeta').textContent = (f.size / 1048576).toFixed(1) + ' MB';
  $('#pickCard').hidden = true; $('#fileCard').hidden = false; $('#resCard').hidden = true; $('#prog').hidden = true; $('#btnRun').hidden = false;
  const a = new Audio(); a.preload = 'metadata'; a.src = URL.createObjectURL(f);
  a.onloadedmetadata = () => { if (isFinite(a.duration)) $('#fMeta').textContent += ' · ' + fmtTime(a.duration); URL.revokeObjectURL(a.src); };
  if (/voz|vocal|acapella|a cappella/i.test(f.name)) setSeg('#segSep', 'none');
  sepHint();
}
async function openMidi(f) {
  try {
    const m = await importMidi(f);
    original = null; file = null;
    const mel = m.tracks.find(t => t.role === 'melody');
    const notes = mel?.notes || [];
    const hist = new Array(12).fill(0); notes.forEach(n => hist[mod(n.p)] += n.d);
    const key = detectKey(hist);
    const total = Math.ceil(songLengthBeats({ tracks: m.tracks }) / m.beatsPerBar) * m.beatsPerBar;
    newSong({ name: m.name, bpm: m.bpm, beatsPerBar: m.beatsPerBar, key, chords: harmonize(notes, key, m.beatsPerBar, total), tracks: m.tracks }); song.chordsAuto = true;
    toast('MIDI abierto: ' + m.tracks.length + ' pista(s)');
    go('editor');
  } catch (e) { console.error(e); toast('No pude abrir ese MIDI'); }
}

function setSeg(sel, v) { $$(sel + ' button').forEach(b => b.classList.toggle('on', b.dataset.v === v)); }
const segVal = sel => $(sel + ' button.on')?.dataset.v;
$$('.seg').forEach(s => s.addEventListener('click', e => { const b = e.target.closest('button'); if (!b || !b.dataset.v) return; $$('#' + s.id + ' button').forEach(x => x.classList.toggle('on', x === b)); s.dispatchEvent(new Event('change')); }));
$('#segWhat').addEventListener('change', () => { $('#whatHint').textContent = segVal('#segWhat') === 'melody' ? 'Saca una sola línea: lo que canta la voz. Ideal para trompetas, violines o para cantarla.' : 'Saca todo lo que suena (acordes incluidos). Sirve más con un piano o una guitarra solos.'; });
$('#segSep').addEventListener('change', sepHint);
let gpuOK = null; (async () => { try { gpuOK = !!(navigator.gpu && await navigator.gpu.requestAdapter()); } catch { gpuOK = false; } sepHint(); })();
function sepHint() {
  const v = segVal('#segSep'), h = $('#sepHint');
  if (v === 'ai') h.innerHTML = 'Quita la música con inteligencia artificial y deja la voz sola: la melodía sale mucho más limpia. La primera vez baja el modelo (98 MB) y se queda guardado; si ya lo usaste en AutoMix no se vuelve a bajar. ' + (gpuOK ? 'Tu equipo tiene GPU: <b>1 a 3 min</b> por canción.' : 'Sin GPU va lento (<b>unos 3 min por minuto</b> de canción). En compu con Chrome va mejor.');
  else if (v === 'fast') h.innerHTML = 'Se queda con lo que suena en el centro (casi siempre la voz) y quita graves y platillos. Tarda segundos. No sirve con grabaciones viejas en mono.';
  else h.innerHTML = 'Úsalo si subes la voz sola (por ejemplo la que sacaste en AutoMix) o un solo instrumento.';
}

// ---------------- sacar MIDI ----------------
function progress(title, frac, sub) {
  $('#prog').hidden = false;
  if (title) $('#pTitle').textContent = title;
  const bar = $('#pBar').parentElement;
  if (frac == null) bar.classList.add('ind'); else { bar.classList.remove('ind'); $('#pBar').style.width = Math.round(frac * 100) + '%'; }
  if (sub !== undefined) $('#pSub').textContent = sub || '';
}
$('#btnCancel').onclick = () => abort?.abort();
$('#btnRun').onclick = () => runTranscription();

function showErr(e) { const el = $('#runErr'); el.hidden = false; el.textContent = 'No se pudo: ' + (e?.message || e) + ' — Mándame captura de este mensaje para arreglarlo.'; }
async function runTranscription() {
  if (!file || abort) return;
  $('#runErr').hidden = true;
  abort = new AbortController(); const signal = abort.signal;
  $('#btnRun').hidden = true; $('#resCard').hidden = true;
  const what = segVal('#segWhat'), sep = segVal('#segSep');
  try {
    progress('Abriendo la canción…', null, '');
    let ab; try { ab = await decodeFile(file); } catch (e) { throw new Error('No pude abrir ese archivo de audio (' + (e?.message || e) + '). Prueba con un MP3.'); }
    let L = ab.getChannelData(0), Rr = ab.numberOfChannels > 1 ? ab.getChannelData(1) : L;
    const stereo = ab.numberOfChannels > 1;
    progress('Escuchando el ritmo y los acordes…', 0, '');
    // todo se trabaja a 22 kHz para que quepa en la memoria del cel
    const [l22, r22] = await resample([L, Rr], ab.sampleRate, 22050, 2);
    const mix22 = new Float32Array(l22.length); for (let i = 0; i < l22.length; i++) mix22[i] = (l22[i] + r22[i]) * 0.5;
    const orig22 = new OfflineAudioContext(2, 22050, 22050).createBuffer(2, l22.length, 22050);
    orig22.copyToChannel(l22, 0); orig22.copyToChannel(r22, 1);
    if (sep !== 'ai') { L = Rr = ab = null; } // suelta el audio grande
    const an = await analyze(mix22, 22050, f => progress(null, f));
    const tempo = detectTempo(an);
    let voice22;
    if (sep === 'ai') {
      const { separateVocals } = await import('./demucs.js');
      const src44 = ab.sampleRate === 44100 ? [L, Rr] : await resample([L, Rr], ab.sampleRate, 44100, 2);
      const [vl, vr] = await separateVocals(src44[0], src44[1], (t, f, s) => progress(t, f, s), signal);
      [voice22] = await resample([vl, vr], 44100, 22050, 1);
    } else if (sep === 'fast' && stereo) {
      progress('Aislando la voz…', 0, '');
      voice22 = await isolateCenter(l22, r22, 22050, f => progress(null, f));
    } else voice22 = mix22;
    if (signal.aborted) throw new DOMException('cancelado', 'AbortError');
    progress('Cargando el oído de la IA…', null, 'Basic Pitch');
    let out = await runModel(voice22, f => progress('Sacando las notas…', f, Math.round(f * 100) + '%'), m => progress(m, null), signal);
    progress('Acomodando la melodía…', null, '');
    await yieldUI();
    let notes = what === 'melody' ? await melodyNotes(out) : polyNotes(out);
    if (!notes.length && backend() === 'webgl') { // la GPU del cel a veces falla: otra vez con el procesador
      await useCpu();
      out = await runModel(voice22, f => progress('Sacando las notas (modo seguro)…', f, Math.round(f * 100) + '%'), m => progress(m, null), signal);
      notes = what === 'melody' ? await melodyNotes(out) : polyNotes(out);
    }
    if (!notes.length && sep !== 'none') { // a lo mejor limpiar la voz se llevó todo: prueba con la mezcla
      progress('Probando con la canción completa…', null, '');
      out = await runModel(mix22, f => progress('Sacando las notas…', f, Math.round(f * 100) + '%'), m => progress(m, null), signal);
      notes = what === 'melody' ? await melodyNotes(out) : polyNotes(out);
    }
    if (!notes.length) throw new Error('No encontré notas. Prueba con "Limpiar la voz: No hace falta" o con otra parte de la canción.');
    // tono con el audio + la melodía
    const hist = chromaTotal(an); const mh = new Array(12).fill(0); notes.forEach(n => mh[mod(n.p)] += n.dur);
    const mx = Math.max(...hist) || 1, mm = Math.max(...mh) || 1;
    const key = detectKey(hist.map((v, i) => v / mx + 0.6 * mh[i] / mm));
    // a tiempos musicales
    // afina tempo y fase con los ataques de las notas + los golpes del audio
    const ons = notes.map(n => ({ t: n.time, w: Math.min(1.5, 0.4 + n.dur) })).concat(fluxPeaks(an));
    const g = refineGrid(ons, tempo.bpm, tempo.offsetSec);
    tempo.bpm = g.bpm; tempo.offsetSec = pickDownbeat(an, g.bpm, g.offsetSec, tempo.beatsPerBar);
    const spb = 60 / tempo.bpm, barSec = spb * tempo.beatsPerBar;
    let off = tempo.offsetSec; const first = Math.min(...notes.map(n => n.time));
    while (first < off - 0.05) off -= barSec;
    const beatsNotes = notes.map(n => ({ t: (n.time - off) / spb, d: Math.max(0.1, n.dur / spb), p: n.p, v: n.v }));
    quantizeNotes(beatsNotes, 0.25, 0.5);
    const totalBeats = Math.ceil(Math.max(...beatsNotes.map(n => n.t + n.d)) / tempo.beatsPerBar + 1) * tempo.beatsPerBar;
    const chords = detectChords(an, { ...tempo, offsetSec: off }, key, totalBeats);
    original = { buffer: orig22, bpm: tempo.bpm, offsetSec: off };
    newSong({ name: $('#fName').textContent, bpm: tempo.bpm, beatsPerBar: tempo.beatsPerBar, key, chords,
      tracks: [{ id: 'mel', name: 'Melodía', inst: what === 'melody' ? 'trumpet' : 'piano', role: 'melody', notes: beatsNotes, vol: 0.85, pan: 0 }] });
    showResult();
    saveProject(true);
  } catch (e) {
    console.error(e);
    if (e.name === 'AbortError') toast('Cancelado'); else { toast(e.message || 'Algo falló', 5000); showErr(e); }
    $('#btnRun').hidden = false;
  } finally { abort = null; $('#prog').hidden = true; }
}
function showResult() {
  const mel = song.tracks.find(t => t.role === 'melody');
  $('#resCard').hidden = false;
  $('#rKey').textContent = keyName(song.key);
  $('#rBpm').textContent = song.bpm;
  $('#rMeter').textContent = song.beatsPerBar + '/4';
  $('#rNotes').textContent = mel?.notes.length ?? 0;
  $('#rChords').textContent = 'Acordes: ' + chordList(16);
}
const chordList = (n = 12) => { const cs = song.chords.slice(0, n).map(c => chordName({ root: c.root + (song.transpose || 0), q: c.q })); return cs.join(' · ') + (song.chords.length > n ? ' …' : ''); };
$('#btnGoEdit').onclick = () => go('editor');
$('#btnGoArr').onclick = () => go('arreglo');
$('#btnPlayRes').onclick = () => togglePlay();

// ---------------- proyecto ----------------
function newSong(s) {
  stop();
  song = { id: newId(), name: s.name || 'Mi canción', bpm: s.bpm || 100, beatsPerBar: s.beatsPerBar || 4, key: s.key || { tonic: 0, mode: 'major' }, chords: s.chords || [], transpose: 0, style: null, tracks: [] };
  s.tracks.forEach(t => addTrack(t));
  curTrackId = song.tracks[0]?.id; playhead = 0; undo.length = 0;
  $('#songTitle').textContent = song.name;
  updateTransport();
  roll.sel.clear(); roll.x0 = 0; setTimeout(() => roll.focusNotes(), 50);
}
function addTrack(t) {
  const used = new Set(song.tracks.map(x => x.color));
  const color = t.color || COLORS.find(c => !used.has(c)) || COLORS[song.tracks.length % COLORS.length];
  const tr = { vol: 0.8, pan: 0, mute: false, solo: false, ...t, color };
  if (song.tracks.some(x => x.id === tr.id)) tr.id = tr.id + '_' + newId();
  song.tracks.push(tr); return tr;
}
const curTrack = () => song?.tracks.find(t => t.id === curTrackId) || song?.tracks[0];
function snapshot() { if (!song) return; undo.push(JSON.stringify({ tracks: song.tracks, chords: song.chords, transpose: song.transpose, bpm: song.bpm, beatsPerBar: song.beatsPerBar, key: song.key })); if (undo.length > 40) undo.shift(); }
function changed() { player.updateMix(song.tracks); scheduleSave(); }
let saveT = null; function scheduleSave() { clearTimeout(saveT); saveT = setTimeout(() => saveProject(true), 1500); }

// IndexedDB para guardar proyectos (con el audio original)
function idb() { return new Promise((res, rej) => { const r = indexedDB.open('midi-magic', 1); r.onupgradeneeded = () => r.result.createObjectStore('projects', { keyPath: 'id' }); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
async function dbDo(mode, fn) { const db = await idb(); return new Promise((res, rej) => { const tx = db.transaction('projects', mode); const st = tx.objectStore('projects'); const r = fn(st); tx.oncomplete = () => res(r?.result); tx.onerror = () => rej(tx.error); }); }
async function saveProject(quiet) {
  if (!song) return;
  try {
    const rec = { id: song.id, name: song.name, updated: Date.now(), song: JSON.parse(JSON.stringify(song)), file: file || null, orig: original ? { bpm: original.bpm, offsetSec: original.offsetSec } : null };
    await dbDo('readwrite', st => st.put(rec));
    if (!quiet) toast('Proyecto guardado');
    listProjects();
  } catch (e) { console.warn(e); if (!quiet) toast('No se pudo guardar'); }
}
async function listProjects() {
  try {
    const all = (await dbDo('readonly', st => st.getAll())) || [];
    all.sort((a, b) => b.updated - a.updated);
    $('#projCard').hidden = !all.length;
    $('#projList').innerHTML = all.map(p => `<div class="pi" data-id="${p.id}"><div class="grow"><b>${esc(p.name)}</b><span>${new Date(p.updated).toLocaleString()} · ${p.song.tracks.length} pista(s) · ${keyName(p.song.key)} · ${p.song.bpm} BPM</span></div><button class="btn sm" data-a="open">Abrir</button><button class="btn sm icon" data-a="del">🗑</button></div>`).join('');
  } catch (e) { console.warn(e); }
}
$('#projList').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return; const id = b.closest('.pi').dataset.id;
  if (b.dataset.a === 'del') { ask('¿Borrar este proyecto?', 'Borrar', async () => { await dbDo('readwrite', st => st.delete(id)); listProjects(); }); return; }
  const rec = await dbDo('readonly', st => st.get(id)); if (!rec) return;
  stop(); song = rec.song; curTrackId = song.tracks[0]?.id; file = rec.file; original = null; undo.length = 0;
  $('#songTitle').textContent = song.name;
  if (file && rec.orig) { try { const ab = await decodeFile(file); original = { buffer: ab, ...rec.orig }; } catch {} }
  updateTransport(); go('editor'); setTimeout(() => roll.focusNotes(), 60);
});
$('#btnSave').onclick = () => saveProject(false);
$('#btnNew').onclick = () => { stop(); song = null; original = null; file = null; $('#songTitle').textContent = 'Melodía a MIDI y arreglos'; $('#fileCard').hidden = true; $('#resCard').hidden = true; $('#pickCard').hidden = false; updateTransport(); go('cancion'); };

// ---------------- editor ----------------
const roll = new PianoRoll($('#roll'), {
  getSong: () => song || { tracks: [], chords: [], bpm: 100, beatsPerBar: 4 },
  getTrack: () => curTrack(),
  onChange: () => { changed(); renderChips(); },
  onSeek: b => { playhead = b; roll.playhead = b; roll.draw(); updatePos(); if (playing) startPlay(); },
  onPreview: p => { const t = curTrack(); if (t && t.inst !== 'drums') player.preview(t, p + (song.transpose || 0), 92, 0.45); },
  onChordClick: b => chordDialog(b),
});
const _down = roll.down.bind(roll); roll.down = e => { if (!roll.drag) snapshot(); _down(e); };

function renderEditor() { renderChips(); $('#inBpm').value = song?.bpm ?? ''; $('#selMeter').value = String(song?.beatsPerBar ?? 4); $('#trVal').textContent = song ? (song.transpose > 0 ? '+' : '') + song.transpose : 0; roll.draw(); }
function renderChips() {
  if (!song) { $('#trackChips').innerHTML = '<span class="hint">Primero sube una canción o abre un MIDI.</span>'; return; }
  $('#trackChips').innerHTML = song.tracks.map(t => `<button class="chip ${t.id === curTrackId ? 'on' : ''} ${t.mute ? 'muted' : ''}" data-id="${t.id}"><i style="background:${t.color}"></i>${esc(t.name)} <small>${t.notes.length}</small></button>`).join('');
}
$('#trackChips').addEventListener('click', e => { const b = e.target.closest('.chip'); if (!b) return; curTrackId = b.dataset.id; roll.sel.clear(); renderChips(); roll.draw(); });
$('#segMode').addEventListener('change', () => { roll.mode = segVal('#segMode'); });
$('#selGrid').onchange = e => { roll.grid = +e.target.value; roll.draw(); };
$('#zIn').onclick = () => roll.zoomX(1.3); $('#zOut').onclick = () => roll.zoomX(1 / 1.3);
$('#btnDel').onclick = () => { snapshot(); roll.deleteNotes(); };
$('#btnUndo').onclick = () => {
  const s = undo.pop(); if (!s || !song) return toast('Nada que deshacer');
  Object.assign(song, JSON.parse(s)); if (!song.tracks.some(t => t.id === curTrackId)) curTrackId = song.tracks[0]?.id;
  roll.sel.clear(); renderEditor(); changed();
};
document.addEventListener('keydown', e => {
  if (e.target.matches('input, select, textarea')) return;
  if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
  if ((e.key === 'Delete' || e.key === 'Backspace') && roll.sel.size) { snapshot(); roll.deleteNotes(); }
  if ((e.metaKey || e.ctrlKey) && e.key === 'z') { e.preventDefault(); $('#btnUndo').click(); }
});

export function quantizeNotes(notes, grid, strength = 1) {
  for (const n of notes) {
    const s = Math.round(n.t / grid) * grid, e0 = n.t + n.d, e = Math.max(s + grid / 2, Math.round(e0 / grid) * grid);
    n.t = n.t + (s - n.t) * strength; const ne = e0 + (e - e0) * strength; n.d = Math.max(grid / 2, ne - n.t);
  }
  notes.sort((a, b) => a.t - b.t);
  // que no se encimen en la misma nota
  for (let i = 0; i < notes.length - 1; i++) for (let j = i + 1; j < notes.length && notes[j].t < notes[i].t + notes[i].d; j++) if (notes[j].p === notes[i].p) notes[i].d = Math.max(0.05, notes[j].t - notes[i].t);
}
$('#btnQuant').onclick = () => {
  const t = curTrack(); if (!t) return; snapshot();
  const list = roll.sel.size ? t.notes.filter(n => roll.sel.has(n)) : t.notes;
  quantizeNotes(list, roll.grid, 1); t.notes.sort((a, b) => a.t - b.t); changed(); roll.draw();
  toast('Notas acomodadas a ' + $('#selGrid').selectedOptions[0].text);
};
$('#btnClean').onclick = () => {
  const t = curTrack(); if (!t) return; snapshot();
  const before = t.notes.length, min = Math.max(0.2, roll.grid / 2);
  t.notes = t.notes.filter(n => n.d >= min);
  // une notas iguales pegaditas
  const out = []; for (const n of t.notes) { const l = out[out.length - 1]; if (l && l.p === n.p && n.t - (l.t + l.d) < 0.06 && n.d < 0.5) l.d = n.t + n.d - l.t; else out.push(n); }
  t.notes = out; roll.sel.clear(); changed(); renderChips(); roll.draw();
  toast(`Quité ${before - t.notes.length} nota(s) muy cortas`);
};
$('#trDown').onclick = () => setTranspose(-1); $('#trUp').onclick = () => setTranspose(1);
function setTranspose(d) { if (!song) return; song.transpose = Math.max(-12, Math.min(12, (song.transpose || 0) + d)); $('#trVal').textContent = (song.transpose > 0 ? '+' : '') + song.transpose; updateTransport(); roll.draw(); changed(); if (playing) startPlay(); }
$('#inBpm').onchange = e => { if (!song) return; const v = Math.max(30, Math.min(260, +e.target.value || song.bpm)); snapshot(); song.bpm = v; e.target.value = v; updateTransport(); changed(); if (playing) startPlay(); };
$('#selMeter').onchange = e => { if (!song) return; snapshot(); song.beatsPerBar = +e.target.value; roll.draw(); changed(); };

// mezclador
$('#btnMixer').onclick = () => { $('#mixer').hidden = !$('#mixer').hidden; renderMixer(); };
$('#mixClose').onclick = () => { $('#mixer').hidden = true; };
function instOptions(sel, drums = false) {
  return Object.entries(INSTRUMENTS).filter(([k]) => drums ? k === 'drums' : k !== 'drums').map(([k, v]) => `<option value="${k}" ${k === sel ? 'selected' : ''}>${v.name}</option>`).join('');
}
function renderMixer() {
  if (!song) return;
  $('#mixList').innerHTML = song.tracks.map(t => `<div class="mt" data-id="${t.id}">
    <div class="r1"><i style="width:12px;height:12px;border-radius:50%;background:${t.color}"></i><b>${esc(t.name)}</b>
      <button class="tog m ${t.mute ? 'on' : ''}" data-a="mute">M</button><button class="tog s ${t.solo ? 'on' : ''}" data-a="solo">S</button>
      <button class="btn sm icon" data-a="del" title="Borrar pista">🗑</button></div>
    <div class="r2"><select data-a="inst" ${t.inst === 'drums' ? 'disabled' : ''}>${instOptions(t.inst, t.inst === 'drums')}</select>
      <input type="range" min="0" max="1.2" step="0.02" value="${t.vol}" data-a="vol" title="Volumen"></div></div>`).join('') +
    `<button class="btn sm" id="addTrack" style="margin-top:10px">+ Pista vacía</button>`;
}
$('#mixList').addEventListener('click', e => {
  if (e.target.id === 'addTrack') { snapshot(); const t = addTrack({ id: 't' + newId(), name: 'Pista ' + (song.tracks.length + 1), inst: 'piano', notes: [], role: 'arr' }); curTrackId = t.id; renderMixer(); renderChips(); roll.draw(); return; }
  const b = e.target.closest('button[data-a]'); if (!b) return; const t = song.tracks.find(x => x.id === b.closest('.mt').dataset.id);
  if (b.dataset.a === 'mute') t.mute = !t.mute;
  if (b.dataset.a === 'solo') t.solo = !t.solo;
  if (b.dataset.a === 'del') { if (song.tracks.length === 1) return toast('Debe quedar al menos una pista'); snapshot(); song.tracks = song.tracks.filter(x => x !== t); if (curTrackId === t.id) curTrackId = song.tracks[0].id; }
  changed(); renderMixer(); renderChips(); roll.draw();
});
$('#mixList').addEventListener('input', e => { const el = e.target; const t = song.tracks.find(x => x.id === el.closest('.mt')?.dataset.id); if (!t) return; if (el.dataset.a === 'vol') { t.vol = +el.value; player.updateMix(song.tracks); } });
$('#mixList').addEventListener('change', e => { const el = e.target; const t = song.tracks.find(x => x.id === el.closest('.mt')?.dataset.id); if (!t) return; if (el.dataset.a === 'inst') { t.inst = el.value; loadInstrument(t.inst); changed(); } if (el.dataset.a === 'vol') scheduleSave(); });

// acorde: cambiarlo a mano
function chordDialog(beat) {
  if (!song) return;
  const bpb = song.beatsPerBar, sorted = [...song.chords].sort((a, b) => a.beat - b.beat);
  let cur = sorted.filter(c => c.beat <= beat).pop() || { root: song.key.tonic, q: song.key.mode === 'minor' ? 'm' : '' };
  let root = mod(cur.root + (song.transpose || 0)), q = cur.q;
  const start = Math.floor(beat);
  const draw = () => {
    $('#mbox').innerHTML = `<h3>Acorde en el compás ${Math.floor(start / bpb) + 1}, tiempo ${start % bpb + 1}</h3>
      <div class="grid12">${NOTE_ES.map((n, i) => `<button data-r="${i}" class="${i === root ? 'on' : ''}">${n}</button>`).join('')}</div>
      <div class="gridq">${Object.keys(QUALITIES).map(k => `<button data-q="${k}" class="${k === q ? 'on' : ''}">${k || 'M'}</button>`).join('')}</div>
      <p class="hint">Se aplica desde aquí hasta el siguiente cambio de acorde.</p>
      <div class="row gap"><button class="btn" data-x="del">Quitar cambio</button><span class="grow"></span><button class="btn" data-x="no">Cancelar</button><button class="btn primary" data-x="ok">Listo</button></div>`;
  };
  draw(); $('#modal').hidden = false;
  $('#mbox').onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.r) { root = +b.dataset.r; draw(); return; }
    if (b.dataset.q !== undefined) { q = b.dataset.q; draw(); return; }
    if (b.dataset.x === 'ok') { snapshot(); song.chordsAuto = false; song.chords = song.chords.filter(c => c.beat !== start); song.chords.push({ beat: start, root: mod(root - (song.transpose || 0)), q }); song.chords.sort((a, b) => a.beat - b.beat); changed(); }
    if (b.dataset.x === 'del') { snapshot(); song.chords = song.chords.filter(c => c.beat !== start); changed(); }
    $('#modal').hidden = true; roll.draw();
  };
}
function ask(msg, okLabel, fn) {
  $('#mbox').innerHTML = `<h3>${esc(msg)}</h3><div class="row gap"><span class="grow"></span><button class="btn" data-x="no">Cancelar</button><button class="btn primary" data-x="ok">${esc(okLabel)}</button></div>`;
  $('#modal').hidden = false; $('#mbox').onclick = e => { const b = e.target.closest('button'); if (!b) return; $('#modal').hidden = true; if (b.dataset.x === 'ok') fn(); };
}
$('#modal').addEventListener('click', e => { if (e.target.id === 'modal') $('#modal').hidden = true; });

// ---------------- arreglo ----------------
const EMOJI = { balada: '🎹', bolero: '🌹', mariachi: '🎺', pop: '🎧', cristiano: '🙏' };
let style = ls.get('mm.style', 'balada');
const arrOpts = ls.get('mm.arrOpts', { trumpets: 'both', brass: true });
function renderArr() {
  $('#styles').innerHTML = Object.entries(STYLES).map(([k, s]) => `<button class="style ${k === style ? 'on' : ''}" data-s="${k}"><span class="em">${EMOJI[k]}</span><b>${s.name}</b><span>${s.desc}</span></button>`).join('');
  const o = $('#styleOpts');
  if (style === 'mariachi') o.innerHTML = `<label class="lbl">Trompetas a dos voces</label><div class="seg" id="segTp">
      <button data-v="both" ${arrOpts.trumpets === 'both' ? 'class="on"' : ''}>Intro/final + respuestas</button>
      <button data-v="melody" ${arrOpts.trumpets === 'melody' ? 'class="on"' : ''}>Toda la melodía</button>
      <button data-v="answers" ${arrOpts.trumpets === 'answers' ? 'class="on"' : ''}>Solo respuestas</button></div>
      <p class="hint">Las trompetas tocan en terceras, como en el mariachi. Las "respuestas" entran en los huecos donde no canta la voz. Si tu canción es ranchera valseada pon el compás en 3/4.</p>
      <label class="chk"><input type="checkbox" id="chk34" ${song?.beatsPerBar === 3 ? 'checked' : ''}> Ranchera valseada (3/4)</label>`;
  else if (style === 'balada') o.innerHTML = `<label class="chk"><input type="checkbox" id="chkBrass" ${arrOpts.brass !== false ? 'checked' : ''}> Cornos suaves en los huecos</label><p class="hint">Piano de cola Salamander con arpegios, cuerdas que entran con la voz, bajo y batería con aro.</p>`;
  else o.innerHTML = `<p class="hint">${STYLES[style].desc}</p>`;
  $('#segTp')?.addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; arrOpts.trumpets = b.dataset.v; ls.set('mm.arrOpts', arrOpts); $$('#segTp button').forEach(x => x.classList.toggle('on', x === b)); });
  $('#chkBrass')?.addEventListener('change', e => { arrOpts.brass = e.target.checked; ls.set('mm.arrOpts', arrOpts); });
  $('#chk34')?.addEventListener('change', e => { if (!song) return; snapshot(); song.beatsPerBar = e.target.checked ? 3 : 4; renderArr(); });
  $('#btnArrange').textContent = 'Crear arreglo de ' + STYLES[style].name.toLowerCase();
  $('#noSong').hidden = !!song; $('#arrHead').hidden = !song;
  if (!song) { $('#aKey').textContent = $('#aBpm').textContent = $('#aMeter').textContent = '—'; $('#aChords').textContent = 'Todavía no hay melodía.'; $('#btnArrange').disabled = true; return; }
  $('#btnArrange').disabled = false;
  $('#aKey').textContent = keyName({ ...song.key, tonic: song.key.tonic + (song.transpose || 0) });
  $('#aBpm').textContent = song.bpm; $('#aMeter').textContent = song.beatsPerBar + '/4';
  $('#aChords').textContent = song.chords.length ? 'Acordes: ' + chordList(20) : 'Sin acordes todavía: se sacan de la melodía.';
  $('#selKey').innerHTML = NOTE_ES.flatMap((n, i) => [['major', n + ' mayor'], ['minor', n + ' menor']].map(([m, l]) => `<option value="${i}|${m}" ${i === song.key.tonic && m === song.key.mode ? 'selected' : ''}>${l}</option>`)).join('');
  const mel = song.tracks.find(t => t.role === 'melody');
  $('#selMelInst').innerHTML = MELODY_INSTS.map(k => `<option value="${k}" ${mel?.inst === k ? 'selected' : ''}>${INSTRUMENTS[k].name}</option>`).join('');
}
$('#styles').addEventListener('click', e => { const b = e.target.closest('.style'); if (!b) return; style = b.dataset.s; ls.set('mm.style', style); renderArr(); if (isPhone) $('#btnArrange').scrollIntoView({ block: 'center', behavior: 'smooth' }); });
$('#selKey').onchange = e => { const [t, m] = e.target.value.split('|'); snapshot(); song.key = { tonic: +t, mode: m }; if (song.chordsAuto) song.chords = []; changed(); renderArr(); };
$('#btnHarm').onclick = () => {
  if (!song) return; snapshot();
  const mel = song.tracks.find(t => t.role === 'melody'); const total = Math.ceil(songLengthBeats(song) / song.beatsPerBar + 1) * song.beatsPerBar;
  song.chords = harmonize(mel?.notes || [], song.key, song.beatsPerBar, total, true); song.chordsAuto = true; changed(); renderArr(); toast('Acordes nuevos a partir de la melodía');
};
$('#selMelInst').onchange = e => { const mel = song?.tracks.find(t => t.role === 'melody'); if (mel) { mel.inst = e.target.value; loadInstrument(mel.inst); changed(); } };
$('#btnArrange').onclick = async () => {
  if (!song) return; snapshot();
  if (song.chordsAuto) song.chords = []; // los acordes inventados se rehacen con el compás actual
  const res = arrange(song, style, { ...arrOpts, seed: 11 });
  song.tracks = song.tracks.filter(t => t.role === 'melody' || t.role === 'user');
  res.tracks.forEach(t => addTrack(t));
  if (!song.chords.length) { song.chords = res.chords; song.chordsAuto = true; }
  song.style = style;
  const mel = song.tracks.find(t => t.role === 'melody');
  if (mel && style === 'mariachi' && mel.inst === 'trumpet') mel.inst = 'violins';
  $('#arrMsg').textContent = `Listo: ${res.tracks.length} pistas (${res.tracks.map(t => t.name).join(', ')}). Cargando sonidos…`;
  changed(); renderArr();
  try { await Promise.all(song.tracks.map(t => loadInstrument(t.inst))); $('#arrMsg').textContent = `Listo: ${res.tracks.length} pistas. Dale ▶ para escuchar o ve al Editor para cambiar notas.`; toast('¡Arreglo listo! Dale ▶ para oírlo'); $('#arrMsg').scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) { $('#arrMsg').textContent = 'No pude bajar algunos sonidos. Revisa tu internet.'; }
};
$('#btnArrPlay').onclick = () => togglePlay();
$('#btnDemo').onclick = () => {
  const tune = [[0,1,67],[1,1,69],[2,2,71],[4,1,72],[5,1,71],[6,2,69],[8,1,67],[9,1,64],[10,2,62],[12,3,60],[16,1,67],[17,1,69],[18,2,71],[20,1,74],[21,1,72],[22,2,71],[24,1,69],[25,1,67],[26,1,66],[27,1,69],[28,4,67]];
  original = null; file = null;
  newSong({ name: 'Melodía de ejemplo', bpm: 84, beatsPerBar: 4, key: { tonic: 7, mode: 'major' }, chords: [],
    tracks: [{ id: 'mel', name: 'Melodía', inst: 'trumpet', role: 'melody', notes: tune.map(([t, d, p]) => ({ t: t + 4, d: d * 0.95, p, v: 96 })) }] });
  song.chordsAuto = true; renderArr(); toast('Melodía de ejemplo lista. Ahora escoge un estilo y crea el arreglo');
};
$('#btnDemoSong').onclick = () => go('cancion');
$('#btnDemoMidi').onclick = () => $('#midiIn').click();

// ---------------- exportar ----------------
const safeName = () => (song?.name || 'midi-magic').replace(/[\\/:*?"<>|]+/g, '').slice(0, 60) || 'midi-magic';
$('#exMidiAll').onclick = async () => { if (!song) return toast('No hay canción'); download(await exportMidi(song), safeName() + '.mid'); };
$('#exMidiMel').onclick = async () => { if (!song) return toast('No hay canción'); const m = song.tracks.find(t => t.role === 'melody'); download(await exportMidi(song, m ? [m.id] : null), safeName() + ' (melodía).mid'); };
async function exportAudio(fmt) {
  if (!song) return toast('No hay canción');
  const what = segVal('#segExWhat');
  const ids = song.tracks.filter(t => !t.mute && (what === 'all' || (what === 'backing' ? t.role !== 'melody' : t.role === 'melody'))).map(t => t.id);
  if (!ids.length) return toast(what === 'backing' ? 'Primero crea un arreglo' : 'No hay pistas');
  stop();
  const pr = $('#exProg'); pr.hidden = false; $('#exTitle').textContent = 'Grabando el audio…'; $('#exBar').style.width = '10%';
  try {
    const buf = await renderSong(song, { onlyTracks: ids, withOriginal: $('#exOrig').checked ? 0.8 : 0, original });
    let blob;
    if (fmt === 'mp3') { $('#exTitle').textContent = 'Haciendo el MP3…'; blob = await mp3Blob(buf, f => $('#exBar').style.width = Math.round(10 + 90 * f) + '%'); }
    else blob = wavBlob(buf);
    const suf = what === 'backing' ? ' (pista)' : what === 'melody' ? ' (melodía)' : '';
    download(blob, safeName() + suf + '.' + fmt);
    toast('Listo, se está descargando');
  } catch (e) { console.error(e); toast('No se pudo exportar: ' + e.message); }
  finally { pr.hidden = true; }
}
$('#exMp3').onclick = () => exportAudio('mp3');
$('#exWav').onclick = () => exportAudio('wav');

// ---------------- transporte ----------------
function updateTransport() {
  $('#tOrigWrap').style.display = original ? '' : 'none';
  $('#tInfo').textContent = song ? `${keyName({ ...song.key, tonic: song.key.tonic + (song.transpose || 0) })} · ${song.bpm} BPM${original && song.bpm !== original.bpm ? ' (original ' + original.bpm + ')' : ''}` : 'Sube una canción para empezar';
  updatePos();
}
function updatePos() { const bpb = song?.beatsPerBar || 4; $('#tPos').textContent = `${Math.floor(playhead / bpb) + 1}.${Math.floor(playhead % bpb) + 1}`; }
function setPlayIcon(on) { $('#tPlayIco').innerHTML = on ? '<path d="M7 4h4v16H7zM14 4h4v16h-4z"/>' : '<path d="M7 4l13 8-13 8z"/>'; }
async function startPlay() {
  if (!song) return toast('Primero sube una canción');
  playing = true; setPlayIcon(true);
  if (song.tracks.some(t => t.notes.length && !player.ctx)) toast('Cargando sonidos…', 1500);
  player.origVol = +$('#tOrig').value;
  try { await player.play(song, playhead, original, b => {
    if (b == null) { playing = false; setPlayIcon(false); roll.playhead = playhead; roll.draw(); return; }
    roll.playhead = b; playhead = b;
    if ($('#p-editor').classList.contains('on')) { roll.follow(b); roll.draw(); }
    updatePos();
  }); } catch (e) { console.error(e); stop(); toast('No pude tocar: ' + (e.message || e) + '. Revisa tu internet (los sonidos se bajan la primera vez).', 5000); }
}
function stop() { player.stop(); playing = false; setPlayIcon(false); }
function togglePlay() { if (playing) stop(); else startPlay(); }
$('#tPlay').onclick = togglePlay;
$('#tStart').onclick = () => { const was = playing; stop(); playhead = 0; roll.playhead = 0; roll.x0 = 0; roll.draw(); updatePos(); if (was) startPlay(); };
$('#tOrig').oninput = e => player.setOrigVol(+e.target.value);
$('#tMetro').onclick = e => { player.metro = !player.metro; e.currentTarget.classList.toggle('on', player.metro); };

// ---------------- inicio ----------------
window.addEventListener('unhandledrejection', e => { console.error(e.reason); toast('Error: ' + (e.reason?.message || e.reason), 5000); });
window.addEventListener('error', e => { toast('Error: ' + e.message, 5000); });
listProjects();
updateTransport();
renderChips();
sepHint();
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
window.MM = { get song() { return song; }, set song(s) { song = s; }, newSong, arrange, player, roll, go, renderSong, exportMidi, original: () => original };
