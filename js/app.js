// Melodizador web: practica tus canciones en cualquier lado (misma lógica que el plugin, sin instalar nada).
// Los datos del análisis vienen del plugin (Canciones → Exportar para la versión web); aquí se reproducen, se editan
// y se guardan las correcciones en el navegador (localStorage).

import { NoteEdits, midiNote } from './edits.js';
import { Engine } from './audio.js';
import { PianoRoll, noteName } from './pianoroll.js';
import { fetchSongList, fetchSong, loadLocalSong } from './song.js';
import { buildMidi } from './midi.js';
import { detectScale, scaleFromIndex, bestTempoPhase } from './theory.js';

const $ = (id) => document.getElementById(id);
const STORE = 'mldz.song.', LAST = 'mldz.last';

const app = {
  song: null,
  notes: [],
  edits: new NoteEdits(),
  st: null,          // ajustes de la canción (se guardan): tuningMode, scale, loop, cycle, metro, voice, guide
  markerT: 0,
  sel: -1,
  preview: null,
  hoverInfo: (s) => { $('hover').textContent = s; },
};
const engine = new Engine();
let roll;

// ---------------------------------------------------------------- utilidades
function toast(msg, ms = 2600) {
  const t = $('toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast.timer); toast.timer = setTimeout(() => { t.hidden = true; }, ms);
}
function overlay(text) { $('overlay').hidden = !text; if (text) $('overlayText').textContent = text; }
function download(name, data, type) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = name; a.rel = 'noopener';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
const safeName = (s) => (s || 'cancion').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80) || 'cancion';

// ---------------------------------------------------------------- referencias que usa el piano roll
app.ref = () => {
  if (!app.song) return 0;
  const m = app.st.tuningMode;
  return m === 2 ? 0 : m === 1 ? app.song.tuning.alternative : app.song.tuning.cents;
};
app.detectedScale = () => app.song ? detectScale(app.song.notes.map((n) => [midiNote(n, app.ref()), n.end - n.start])) : null;
app.scale = () => (app.st.scale === -2 ? null : app.st.scale >= 0 ? scaleFromIndex(app.st.scale) : app.detectedScale());
app.loop = () => ({ a: app.st.loop[0], b: app.st.loop[1] });
app.cycleOn = () => app.st.cycle;
app.metro = () => ({ on: app.st.metro.enabled, bpm: app.st.metro.bpm, first: app.st.metro.firstBeat, bar: app.st.metro.beatsPerBar });
app.marker = () => app.markerT;
app.selected = () => app.sel;
app.isPlaying = () => engine.playing;
app.playPosition = () => engine.position();
app.followOn = () => $('followChk').checked && !app.preview;

// ---------------------------------------------------------------- estado por canción (localStorage)
function defaultsFrom(song) {
  return {
    tuningMode: song.tuningMode, scale: song.scale, loop: song.loop, cycle: song.cycle,
    metro: { ...song.metronome, bpm: song.metronome.bpm || song.tempo.bpm, firstBeat: song.metronome.bpm ? song.metronome.firstBeat : song.tempo.firstBeat },
    voice: song.voiceGain, guide: song.guideGain,
  };
}
function saveNow() {
  clearTimeout(save.timer); save.timer = null;
  if (!app.song) return;
  try { localStorage.setItem(STORE + app.song.id, JSON.stringify({ v: 1, st: app.st, edits: app.edits.toJSON() })); }
  catch { /* almacenamiento lleno o privado: no pasa nada */ }
}
function save() {
  if (!app.song) return;
  clearTimeout(save.timer);
  save.timer = setTimeout(saveNow, 300);
}
// al cerrar / cambiar de app (celular) se guarda ya, sin esperar
addEventListener('pagehide', () => { if (save.timer) saveNow(); });
document.addEventListener('visibilitychange', () => { if (document.hidden && save.timer) saveNow(); });
function restore(song) {
  app.st = defaultsFrom(song);
  app.edits = NoteEdits.fromJSON(song.edits);
  try {
    const saved = JSON.parse(localStorage.getItem(STORE + song.id) || 'null');
    if (saved && saved.v === 1) {
      const s = saved.st || {};
      const num = (x, d) => (typeof x === 'number' && Number.isFinite(x) ? x : d);
      app.st.tuningMode = Math.max(0, Math.min(2, num(s.tuningMode, app.st.tuningMode)));
      app.st.scale = Math.max(-2, Math.min(23, num(s.scale, app.st.scale)));
      if (Array.isArray(s.loop)) app.st.loop = [num(s.loop[0], 0), num(s.loop[1], 0)];
      app.st.cycle = !!s.cycle;
      if (s.metro) app.st.metro = { enabled: !!s.metro.enabled, bpm: num(s.metro.bpm, app.st.metro.bpm), firstBeat: num(s.metro.firstBeat, 0),
        beatsPerBar: Math.max(1, Math.min(12, num(s.metro.beatsPerBar, 4))) };
      app.st.voice = Math.min(1, Math.max(0, num(s.voice, app.st.voice)));
      app.st.guide = Math.min(1, Math.max(0, num(s.guide, app.st.guide)));
      app.edits = NoteEdits.fromJSON(saved.edits);
    }
  } catch { /* datos viejos o dañados: se usan los de la canción */ }
}

// ---------------------------------------------------------------- notas efectivas
app.refreshNotes = () => {
  if (!app.song) return;
  const ref = app.ref();
  app.notes = app.edits.apply(app.song.notes, ref);
  const list = app.notes.filter((n) => !n.deleted).map((n) => ({ start: n.start, end: n.end, midi: midiNote(n, ref) }))
    .sort((a, b) => a.start - b.start);
  for (let k = 0; k + 1 < list.length; k++) list[k].end = Math.min(list[k].end, list[k + 1].start);
  engine.setNotes(list, ref);
  if (app.sel >= app.notes.length) app.sel = -1;
  const n = app.edits.size;
  $('editsInfo').textContent = n ? `${n} ${n === 1 ? 'corrección' : 'correcciones'} a mano` : '';
  updateNoteBar();
  roll.redraw();
};
function edited() { app.refreshNotes(); save(); }

// ---------------------------------------------------------------- acciones del piano roll
app.setMarker = (t) => { app.markerT = t; roll.redraw(); };
app.select = (i) => { app.sel = i; updateNoteBar(); roll.redraw(); };
app.playFrom = (t) => { app.markerT = t; engine.play(t); updatePlayBtn(); };
app.setLoop = (a, b) => {
  app.st.loop = [a, b];
  engine.setLoop(app.st.cycle, a, b);   // con el ciclo encendido y sonando, salta al inicio del tramo
  save(); roll.redraw();
};
app.keyOn = (m) => engine.keyOn(m);
app.keyOff = () => engine.keyOff();
app.editPitch = (i, m) => {
  const n = app.notes[i]; if (!n) return;
  app.edits.setPitch(n, m, app.ref());
  edited();
};
app.setTiming = (list) => { for (const [n, s, e] of list) app.edits.setTiming(n, s, e); edited(); };
app.restore = (i) => { const n = app.notes[i]; if (n) { app.edits.restore(n); edited(); } };
app.addNoteAt = (t, midi) => {
  let lo = 0, hi = app.song.duration;
  for (const n of app.notes) {
    if (n.deleted) continue;
    if (n.end <= t) lo = Math.max(lo, n.end);
    if (n.start >= t) hi = Math.min(hi, n.start);
    if (n.start < t && n.end > t) return; // dentro de otra nota (en otra fila): no apilar
  }
  let s0 = t, s1 = Math.min(hi, t + 0.25);
  const sy = app.song.syllables.find((s) => s.start <= t && t < s.end);
  if (sy) { s0 = Math.max(lo, sy.start); s1 = Math.min(hi, sy.end); }
  if (s1 - s0 >= 0.04) { app.edits.add(s0, s1, midi); edited(); }
};
// Escucha en bucle de la nota mientras se cambia su altura (como Shift+arrastrar en el plugin)
app.previewStart = (n) => {
  const wasPlaying = engine.playing, pos = engine.position();
  const pad = Math.max(0, (0.15 - (n.end - n.start)) / 2);
  app.preview = { wasPlaying, pos };
  engine.setLoop(true, n.start - pad, n.end + pad);
  engine.play(n.start - pad);
};
app.previewStop = () => {
  if (!app.preview) return;
  const { wasPlaying, pos } = app.preview;
  app.preview = null;
  engine.stop();
  engine.setLoop(app.st.cycle, app.st.loop[0], app.st.loop[1]);
  if (wasPlaying) engine.play(app.st.cycle ? app.st.loop[0] : pos);
  updatePlayBtn();
};

// ---------------------------------------------------------------- menú contextual de una nota
function showMenu(items, x, y) {
  const m = $('menu');
  m.replaceChildren();
  for (const it of items) {
    if (it === '-') { m.appendChild(document.createElement('hr')); continue; }
    if (it.header) { const h = document.createElement('div'); h.className = 'hdr'; h.textContent = it.header; m.appendChild(h); continue; }
    const b = document.createElement('button');
    b.textContent = it.label; b.disabled = !!it.disabled;
    b.addEventListener('click', () => { m.hidden = true; it.run(); });
    m.appendChild(b);
  }
  m.hidden = false;
  const r = m.getBoundingClientRect();
  m.style.left = `${Math.max(4, Math.min(x, innerWidth - r.width - 4))}px`;
  m.style.top = `${Math.max(4, Math.min(y, innerHeight - r.height - 4))}px`;
}
document.addEventListener('pointerdown', (e) => { if (!$('menu').contains(e.target)) $('menu').hidden = true; }, true);

function nextOf(n) {
  let best = -1;
  app.notes.forEach((o, k) => {
    if (!o.deleted && o.start >= n.end - 1e-6 && o.start - n.end < 0.4 && (best < 0 || o.start < app.notes[best].start)) best = k;
  });
  return best;
}
function splitNote(n, t) { app.edits.split(n, t, app.ref()); edited(); }
function joinNext(n) {
  const k = nextOf(n); if (k < 0) return;
  const nx = app.notes[k];
  app.edits.setTiming(n, n.start, nx.end);
  app.edits.deleteNote(nx);
  edited();
}
function changeText(n) {
  const t = window.prompt('Sílaba que se canta en esta nota (vacío = sin texto):', n.text || '');
  if (t !== null) { app.edits.setText(n, t.trim().slice(0, 40)); edited(); }
}
app.noteMenu = (i, t, x, y) => {
  const n = app.notes[i]; if (!n) return;
  const nx = nextOf(n);
  const items = [{ header: `Nota ${noteName(midiNote(n, app.ref()))}${n.text ? ` “${n.text}”` : ''}` }];
  if (n.deleted) items.push({ label: 'Restaurar nota', run: () => app.restore(i) });
  else {
    items.push({ label: 'Partir aquí', disabled: !(t > n.start + 0.03 && t < n.end - 0.03), run: () => splitNote(n, t) });
    items.push({ label: `Unir con la siguiente${nx >= 0 && app.notes[nx].text ? ` (“${app.notes[nx].text}”)` : ''}`, disabled: nx < 0, run: () => joinNext(n) });
    items.push({ label: 'Cambiar texto…', run: () => changeText(n) });
    items.push('-');
    items.push({ label: n.userAdded ? 'Borrar nota (nueva)' : n.probableNoise ? 'Quitar nota (probable ruido)' : 'Quitar nota (ruido)', run: () => { app.edits.deleteNote(n); edited(); } });
    if (!n.userAdded && (n.edited || n.retimed || n.textEdited)) items.push({ label: 'Restaurar (altura, bordes y texto)', run: () => app.restore(i) });
    if (n.splitParent >= 0) items.push({ label: 'Deshacer partición', run: () => { app.edits.unsplit(n); edited(); } });
  }
  showMenu(items, x, y);
};

// ---------------------------------------------------------------- barra de la nota seleccionada
function updateNoteBar() {
  const n = app.notes[app.sel];
  $('noteBar').hidden = !n;
  if (!n) return;
  $('noteLabel').textContent = `${noteName(midiNote(n, app.ref()))}${n.text ? ` “${n.text}”` : ''}${n.deleted ? ' (quitada)' : ''}`;
  const dead = !!n.deleted;
  for (const id of ['nbUp', 'nbDown', 'nbPlay', 'nbSplit', 'nbJoin', 'nbText', 'nbDelete']) $(id).disabled = dead;
  $('nbRestore').disabled = !(n.edited || n.deleted || n.retimed || n.textEdited) || n.userAdded;
  $('nbJoin').disabled = dead || nextOf(n) < 0;
}
function selNote() { return app.notes[app.sel]; }
$('nbUp').addEventListener('click', () => { const n = selNote(); if (n) app.editPitch(app.sel, midiNote(n, app.ref()) + 1); });
$('nbDown').addEventListener('click', () => { const n = selNote(); if (n) app.editPitch(app.sel, midiNote(n, app.ref()) - 1); });
$('nbPlay').addEventListener('pointerdown', () => { const n = selNote(); if (n) app.previewStart(n); });
for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) $('nbPlay').addEventListener(ev, () => app.previewStop());
$('nbSplit').addEventListener('click', () => {
  const n = selNote(); if (!n) return;
  const t = app.markerT > n.start + 0.03 && app.markerT < n.end - 0.03 ? app.markerT : (n.start + n.end) / 2;
  splitNote(n, t);
});
$('nbJoin').addEventListener('click', () => { const n = selNote(); if (n) joinNext(n); });
$('nbText').addEventListener('click', () => { const n = selNote(); if (n) changeText(n); });
$('nbDelete').addEventListener('click', () => { const n = selNote(); if (n) { app.edits.deleteNote(n); edited(); } });
$('nbRestore').addEventListener('click', () => app.restore(app.sel));
$('nbClose').addEventListener('click', () => app.select(-1));

// ---------------------------------------------------------------- controles
function updatePlayBtn() { $('playBtn').textContent = engine.playing && !app.preview ? '■ Parar' : '▶ Reproducir'; }
engine.onEnded = updatePlayBtn;

function togglePlay() {
  if (!app.song) return;
  if (engine.playing) engine.stop();
  else engine.play(app.st.cycle && app.st.loop[1] > app.st.loop[0] ? app.st.loop[0] : app.markerT);
  updatePlayBtn();
}
$('playBtn').addEventListener('click', togglePlay);

function setCycle(on) {
  if (on && !(app.st.loop[1] > app.st.loop[0] + 0.05)) app.st.loop = [roll.view.start, roll.view.start + roll.view.len]; // sin tramo: lo visible
  app.st.cycle = on;
  $('cycleBtn').classList.toggle('on', on);
  engine.setLoop(on, app.st.loop[0], app.st.loop[1]);
  if (on) { engine.play(app.st.loop[0]); updatePlayBtn(); } // a practicar el tramo de una vez
  save(); roll.redraw();
}
$('cycleBtn').addEventListener('click', () => setCycle(!app.st.cycle));

$('voiceRange').addEventListener('input', (e) => { app.st.voice = +e.target.value; engine.setLevels(app.st.voice, app.st.guide); save(); });
$('guideRange').addEventListener('input', (e) => { app.st.guide = +e.target.value; engine.setLevels(app.st.voice, app.st.guide); save(); });
$('followChk').addEventListener('change', () => roll.redraw());

function onsets() {
  return app.notes.filter((n) => !n.deleted && !n.melisma).map((n) => [n.start, 0.4 + Math.min(1, (n.end - n.start) / 0.4)]);
}
function setBpm(bpm, phase) {
  bpm = Math.max(30, Math.min(260, bpm));
  app.st.metro.bpm = bpm;
  app.st.metro.firstBeat = phase ?? bestTempoPhase(onsets(), bpm);
  syncMetro();
}
function syncMetro() {
  const m = app.st.metro;
  $('metroBtn').classList.toggle('on', m.enabled);
  $('bpmInput').value = m.bpm ? m.bpm.toFixed(1) : '';
  $('beatsSelect').value = String(m.beatsPerBar);
  engine.setMetronome(app.metro());
  save(); roll.redraw();
}
$('metroBtn').addEventListener('click', () => { app.st.metro.enabled = !app.st.metro.enabled; syncMetro(); });
$('bpmInput').addEventListener('change', (e) => { const v = parseFloat(e.target.value); if (v > 0) setBpm(v); });
$('beatsSelect').addEventListener('change', (e) => { app.st.metro.beatsPerBar = +e.target.value; syncMetro(); });
$('bpmMenuBtn').addEventListener('click', (e) => {
  const est = app.song?.tempo;
  const r = e.currentTarget.getBoundingClientRect();
  const items = [{ header: 'Tempo del metrónomo (la voz sola no marca un pulso claro)' }];
  if (est && est.bpm > 0) {
    items.push({ label: `Estimado de la voz: ${est.bpm.toFixed(1)} BPM`, run: () => setBpm(est.bpm, est.firstBeat) });
    items.push({ label: `El doble: ${(est.bpm * 2).toFixed(1)} BPM`, disabled: est.bpm * 2 > 260, run: () => setBpm(est.bpm * 2) });
    items.push({ label: `La mitad: ${(est.bpm / 2).toFixed(1)} BPM`, disabled: est.bpm / 2 < 30, run: () => setBpm(est.bpm / 2) });
  }
  items.push({ label: 'Volver a encajar el pulso con este BPM', run: () => setBpm(app.st.metro.bpm) });
  showMenu(items, r.left, r.bottom + 4);
});

function fillScaleSelect() {
  const s = $('scaleSelect'), det = app.detectedScale();
  s.replaceChildren();
  const add = (v, t) => { const o = document.createElement('option'); o.value = String(v); o.textContent = t; s.appendChild(o); };
  add(-1, det ? `Escala: auto (${det.label()})` : 'Escala: auto');
  add(-2, 'Sin escala');
  for (let i = 0; i < 24; i++) { const sc = scaleFromIndex(i); add(i, `${sc.label()} (= ${sc.relative()})`); }
  s.value = String(app.st.scale);
}
$('scaleSelect').addEventListener('change', (e) => { app.st.scale = +e.target.value; save(); roll.redraw(); });

function fillTuningSelect() {
  const s = $('tuningSelect'), t = app.song.tuning;
  const hz = (c) => (440 * Math.pow(2, c / 1200)).toFixed(1);
  s.replaceChildren();
  [[0, `Afinación auto: A=${hz(t.cents)} (${Math.round(t.cents)}c)`], [1, `Alternativa: A=${hz(t.alternative)} (${Math.round(t.alternative)}c)`], [2, 'Estándar: A=440']]
    .forEach(([v, txt]) => { const o = document.createElement('option'); o.value = String(v); o.textContent = txt; s.appendChild(o); });
  s.value = String(app.st.tuningMode);
}
$('tuningSelect').addEventListener('change', (e) => { app.st.tuningMode = +e.target.value; fillScaleSelect(); app.refreshNotes(); save(); });

$('zoomIn').addEventListener('click', () => roll.zoomBy(0.6));
$('zoomOut').addEventListener('click', () => roll.zoomBy(1 / 0.6));
$('fitBtn').addEventListener('click', () => roll.fitAll());
$('lyricsBtn').addEventListener('click', () => { $('lyricsPanel').hidden = !$('lyricsPanel').hidden; $('lyricsBtn').classList.toggle('on', !$('lyricsPanel').hidden); });

// Menú ⋮
$('menuBtn').addEventListener('click', (e) => {
  const r = e.currentTarget.getBoundingClientRect();
  showMenu([
    { label: 'Exportar MIDI de la melodía', disabled: !app.song, run: exportMidi },
    { label: 'Exportar mis correcciones (.json)', disabled: !app.song, run: exportEdits },
    { label: 'Importar correcciones (.json)…', disabled: !app.song, run: () => $('editsInput').click() },
    '-',
    { label: `Restaurar todas las notas (${app.edits.size} correcciones)`, disabled: !app.edits.size,
      run: () => { if (confirm('¿Quitar todas tus correcciones de esta canción?')) { app.edits.clear(); edited(); } } },
    '-',
    { label: 'Ayuda', run: () => $('helpDlg').showModal() },
  ], r.right - 240, r.bottom + 4);
});
$('helpClose').addEventListener('click', () => $('helpDlg').close());

function exportMidi() {
  const v = window.prompt('Tempo del proyecto de Ableton (BPM) — el clip se ajusta a ese tempo:', '120');
  const bpm = parseFloat(v);
  if (!(bpm >= 20 && bpm <= 400)) return;
  const ref = app.ref();
  const list = app.notes.filter((n) => !n.deleted).map((n) => ({ start: n.start, end: n.end, midi: midiNote(n, ref), text: n.text }));
  download(`${safeName(app.song.title)} (melodía).mid`, buildMidi(list, bpm, app.song.title), 'audio/midi');
}
function exportEdits() {
  const data = { format: 'melodizador-edits', version: 1, song: app.song.title, edits: app.edits.toJSON() };
  download(`${safeName(app.song.title)} (correcciones).json`, JSON.stringify(data, null, 1), 'application/json');
}
$('editsInput').addEventListener('change', async (e) => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f || f.size > 4 * 1024 * 1024) return;
  try {
    const j = JSON.parse(await f.text());
    const src = j.format === 'melodizador-edits' ? j.edits : j.format === 'melodizador-song' ? j.edits : null; // también una canción del plugin
    if (!src) throw new Error();
    app.edits = NoteEdits.fromJSON(src);
    edited();
    toast(`Correcciones importadas (${app.edits.size})`);
  } catch { toast('Ese archivo no tiene correcciones de Melodizador'); }
});

// ---------------------------------------------------------------- canciones
async function openSong(loader, label) {
  if (save.timer) saveNow(); // lo pendiente de la canción anterior
  engine.stop(); updatePlayBtn();
  overlay(`Cargando ${label}…`);
  try {
    const song = await loader();
    engine.ensure();
    overlay('Preparando audio…');
    const buf = await engine.setAudio(song.audioData, song);
    song.audioData = null;
    app.song = song;
    app.sel = -1; app.markerT = 0;
    restore(song);
    roll.setEnvelope(buf, engine.offset);
    $('voiceRange').value = app.st.voice; $('guideRange').value = app.st.guide;
    engine.setLevels(app.st.voice, app.st.guide);
    fillTuningSelect(); fillScaleSelect();
    $('cycleBtn').classList.toggle('on', app.st.cycle);
    engine.setLoop(app.st.cycle, app.st.loop[0], app.st.loop[1]);
    syncMetro();
    app.refreshNotes();
    $('lyricsText').textContent = song.lyrics || '(sin letra)';
    $('status').textContent = `${song.title} · ${song.duration.toFixed(0)} s · ${app.notes.length} notas`;
    document.title = `${song.title} · Melodizador`;
    // en pantallas chicas se empieza con ~10 s visibles; en grandes, toda la canción
    roll.fitAll();
    if (innerWidth < 700) roll.focus(0, 10);
    if (!song.id.startsWith('local-')) localStorage.setItem(LAST, song.id);
    overlay('');
  } catch (err) {
    overlay('');
    toast(`No se pudo abrir: ${err.message || err}`, 5000);
  }
}

$('songSelect').addEventListener('change', (e) => { const id = e.target.value; if (id) openSong(() => fetchSong(id, overlay), e.target.selectedOptions[0].textContent); });
$('openLocal').addEventListener('click', () => $('fileInput').click());
$('fileInput').addEventListener('change', (e) => {
  const files = e.target.files; if (!files.length) return;
  openSong(() => loadLocalSong(files), 'canción local').finally(() => { e.target.value = ''; });
});

// Teclado (PC)
document.addEventListener('keydown', (e) => {
  if (e.target.matches('input, select, textarea')) return;
  if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
  else if (e.key === 'Escape') { $('menu').hidden = true; if (app.st?.cycle) setCycle(false); }
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'l') { e.preventDefault(); if (app.song) setCycle(!app.st.cycle); }
  else if ((e.key === 'Delete' || e.key === 'Backspace') && app.notes[app.sel] && !app.notes[app.sel].deleted) { app.edits.deleteNote(app.notes[app.sel]); edited(); }
});

// Desbloquear el audio en el primer toque (iOS / Chrome Android)
document.addEventListener('pointerdown', () => engine.ensure(), { once: true, capture: true });

// ---------------------------------------------------------------- arranque
async function start() {
  app.st = { tuningMode: 0, scale: -1, loop: [0, 0], cycle: false, metro: { enabled: false, bpm: 0, firstBeat: 0, beatsPerBar: 4 }, voice: 0.8, guide: 0.5 };
  roll = new PianoRoll($('roll'), app);
  let songs = [];
  try { songs = await fetchSongList(); } catch (e) { toast(e.message, 5000); }
  const sel = $('songSelect');
  for (const s of songs) { const o = document.createElement('option'); o.value = s.id; o.textContent = s.title; sel.appendChild(o); }
  const last = localStorage.getItem(LAST);
  const first = songs.find((s) => s.id === last) || songs[0];
  if (first) { sel.value = first.id; await openSong(() => fetchSong(first.id, overlay), first.title); }
  else { overlay(''); toast('No hay canciones publicadas: usa Abrir… para cargar una desde el dispositivo', 6000); }
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost'))
    navigator.serviceWorker.register('sw.js').catch(() => {});
}
if (new URLSearchParams(location.search).has('debug')) window.__mldz = { app, engine, get roll() { return roll; } }; // solo pruebas
start();
