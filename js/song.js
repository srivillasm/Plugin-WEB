// Módulo de carga de pistas: canciones publicadas (songs/index.json) o un paquete local (song.json + audio)
// elegido desde el dispositivo. Todo se valida: los datos de la canción nunca se interpretan como HTML/código.

const MAX_JSON_BYTES = 8 * 1024 * 1024;
const MAX_AUDIO_BYTES = 60 * 1024 * 1024;
const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const AUDIO_RE = /^[A-Za-z0-9_.-]{1,64}\.(mp3|m4a|ogg|opus|wav|webm)$/i;

const finite = (x, d = 0) => (typeof x === 'number' && Number.isFinite(x) ? x : d);
const str = (x, max = 200) => (typeof x === 'string' ? x.slice(0, max) : '');

export async function fetchSongList() {
  const r = await fetch('songs/index.json', { cache: 'no-cache' });
  if (!r.ok) throw new Error('No se pudo leer la lista de canciones');
  const j = await r.json();
  const songs = Array.isArray(j.songs) ? j.songs : [];
  return songs.filter((s) => s && ID_RE.test(s.id)).map((s) => ({ id: s.id, title: str(s.title, 120) || s.id }));
}

async function readLimited(resp, max) {
  const len = Number(resp.headers.get('content-length') || 0);
  if (len > max) throw new Error('Archivo demasiado grande');
  const buf = await resp.arrayBuffer();
  if (buf.byteLength > max) throw new Error('Archivo demasiado grande');
  return buf;
}

// Canción publicada en el sitio
export async function fetchSong(id, onProgress) {
  if (!ID_RE.test(id)) throw new Error('Canción no válida');
  const base = `songs/${id}/`;
  const r = await fetch(base + 'song.json', { cache: 'no-cache' });
  if (!r.ok) throw new Error('No se encontró la canción');
  const json = JSON.parse(new TextDecoder().decode(await readLimited(r, MAX_JSON_BYTES)));
  const song = parseSong(json);
  if (!AUDIO_RE.test(song.audio)) throw new Error('Audio no válido');
  onProgress?.('Descargando audio…');
  const ra = await fetch(base + song.audio);
  if (!ra.ok) throw new Error('No se encontró el audio');
  song.audioData = await readLimited(ra, MAX_AUDIO_BYTES);
  song.id = id;
  return song;
}

// Paquete local: el usuario elige song.json y el audio (no se sube a ningún lado)
export async function loadLocalSong(files) {
  const list = [...files];
  const jsonFile = list.find((f) => /\.json$/i.test(f.name));
  const audioFile = list.find((f) => /\.(mp3|m4a|ogg|opus|wav|webm|flac|aiff?)$/i.test(f.name));
  if (!jsonFile || !audioFile) throw new Error('Elige el song.json y el archivo de audio (los dos a la vez)');
  if (jsonFile.size > MAX_JSON_BYTES || audioFile.size > MAX_AUDIO_BYTES) throw new Error('Archivo demasiado grande');
  const song = parseSong(JSON.parse(await jsonFile.text()));
  song.audioData = await audioFile.arrayBuffer();
  song.id = 'local-' + (song.title || jsonFile.name).toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40);
  return song;
}

// Valida y normaliza song.json (formato "melodizador-web-song", lo escribe el plugin: Canciones → Exportar para la web)
export function parseSong(j) {
  if (!j || j.format !== 'melodizador-web-song') throw new Error('No es una canción de Melodizador');
  const notes = (Array.isArray(j.notes) ? j.notes : []).slice(0, 20000).filter(Array.isArray).map((r) => {
    const flags = finite(r[6]);
    return {
      start: finite(r[0]), end: finite(r[1]), midiRaw: finite(r[2], 60), spread: finite(r[3]), text: str(r[4], 40),
      kind: finite(r[5]), melisma: !!(flags & 1), octaveFixed: !!(flags & 2), approximate: !!(flags & 4), probableNoise: !!(flags & 8),
      confidence: finite(r[7], 1),
    };
  }).filter((n) => n.end > n.start);
  const syllables = (Array.isArray(j.syllables) ? j.syllables : []).slice(0, 20000).filter(Array.isArray).map((r) => ({
    start: finite(r[0]), end: finite(r[1]), nucleusStart: finite(r[2]), nucleusEnd: finite(r[3]), phrase: finite(r[4]),
    text: str(r[5], 40), kind: finite(r[6], -1), confidence: finite(r[7], 1),
  }));
  const p = j.pitch || {};
  const pm = Array.isArray(p.midi) ? p.midi.slice(0, 2_000_000) : [];
  const pd = Array.isArray(p.db) ? p.db.slice(0, 2_000_000) : [];
  const t = j.tuning || {}, te = j.tempo || {}, me = j.metronome || {};
  return {
    title: str(j.title, 120) || 'Canción',
    duration: finite(j.duration),
    audio: str(j.audio, 64),
    encoderDelay: Math.min(0.1, Math.max(0, finite(j.encoderDelay))),
    tuning: { cents: finite(t.cents), alternative: finite(t.alternative) },
    tuningMode: Math.max(0, Math.min(2, Math.round(finite(j.tuningMode)))),
    scale: Math.max(-2, Math.min(23, Math.round(finite(j.scale, -1)))),
    lyrics: str(j.lyrics, 20000),
    notes, syllables,
    pitch: { hop: finite(p.hop, 0.0116) || 0.0116, midi: Float32Array.from(pm, (x) => finite(x)), db: Float32Array.from(pd, (x) => finite(x, -80)) },
    tempo: { bpm: finite(te.bpm), firstBeat: finite(te.firstBeat), confidence: finite(te.confidence) },
    metronome: { enabled: !!me.enabled, bpm: finite(me.bpm), firstBeat: finite(me.firstBeat), beatsPerBar: Math.max(1, Math.min(12, Math.round(finite(me.beatsPerBar, 4)))) },
    loop: Array.isArray(j.loop) ? [finite(j.loop[0]), finite(j.loop[1])] : [0, 0],
    cycle: !!j.cycle,
    voiceGain: Math.min(1, Math.max(0, finite(j.voiceGain, 0.8))),
    guideGain: Math.min(1, Math.max(0, finite(j.guideGain, 0.5))),
    edits: j.edits && typeof j.edits === 'object' ? j.edits : null,
  };
}
