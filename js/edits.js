// Ediciones manuales: capa encima del análisis (port de src/NoteEdits.h; mismo formato JSON que el plugin).
// Clave de cada nota = ms de su inicio antes de editar, con tolerancia ±20 ms.
//   splits — notas partidas (la parte i > 0 tiene clave = ms del corte)
//   added  — notas nuevas · timing — inicio/fin cambiados · pitch — nota MIDI final (−1 = quitada) · text — sílaba

export const DELETED = -1;
const ms = (s) => Math.round(s * 1000);
const EN_DASH = '–';

export function midiNote(n, ref) { return Math.round(n.midiRaw - ref / 100); }
export function centsOff(n, ref) { return (n.midiRaw - ref / 100 - midiNote(n, ref)) * 100; }

export class NoteEdits {
  constructor() { this.clear(); }

  clear() {
    this.pitch = new Map(); this.timing = new Map(); this.splits = new Map(); this.added = new Map(); this.text = new Map();
  }
  get size() { return this.pitch.size + this.timing.size + this.splits.size + this.added.size + this.text.size; }

  static keyOf(n) { return n.editKey >= 0 ? n.editKey : ms(n.start); }

  // Primera clave en [k−20, k+20] (igual que findKey del plugin)
  static findKey(map, k) {
    let best = null;
    for (const key of map.keys()) if (key >= k - 20 && key <= k + 20 && (best === null || key < best)) best = key;
    return best;
  }

  // ---- JSON (filas como en el plugin)
  toJSON() {
    const rows = (m, f) => [...m.entries()].sort((a, b) => a[0] - b[0]).map(f);
    return {
      pitch: rows(this.pitch, ([k, v]) => [k, v]),
      timing: rows(this.timing, ([k, v]) => [k, v[0], v[1]]),
      splits: rows(this.splits, ([k, v]) => [k, [...v]]),
      added: rows(this.added, ([k, v]) => [k, v.start, v.end, v.midi, v.text]),
      text: rows(this.text, ([k, v]) => [k, v]),
    };
  }

  static fromJSON(o) {
    const e = new NoteEdits();
    if (!o || typeof o !== 'object') return e;
    const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
    const each = (name, fn) => { if (Array.isArray(o[name])) for (const r of o[name].slice(0, 20000)) if (Array.isArray(r) && num(r[0]) !== null) fn(r); };
    each('pitch', (r) => { if (num(r[1]) !== null) e.pitch.set(r[0], Math.round(r[1])); });
    each('timing', (r) => { if (num(r[1]) !== null && num(r[2]) !== null) e.timing.set(r[0], [r[1], r[2]]); });
    each('splits', (r) => { if (Array.isArray(r[1])) e.splits.set(r[0], r[1].filter((t) => num(t) !== null)); });
    each('added', (r) => {
      if (num(r[1]) !== null && num(r[2]) !== null && num(r[3]) !== null)
        e.added.set(r[0], { start: r[1], end: r[2], midi: Math.max(0, Math.min(127, Math.round(r[3]))), text: typeof r[4] === 'string' ? r[4] : '' });
    });
    each('text', (r) => { if (typeof r[1] === 'string') e.text.set(r[0], r[1]); });
    return e;
  }

  // ---- notas efectivas (incluye las quitadas, marcadas deleted, para poder restaurarlas)
  apply(notes, ref) {
    const out = [];
    for (const src of notes) {
      const n = { ...src, editKey: ms(src.start), splitParent: -1 };
      const sk = NoteEdits.findKey(this.splits, n.editKey);
      if (sk === null) { out.push(n); continue; }
      const cuts = this.splits.get(sk).filter((t) => t > n.start + 0.02 && t < n.end - 0.02).sort((a, b) => a - b);
      let a = n.start;
      for (let i = 0; i <= cuts.length; i++) {
        const b = i < cuts.length ? cuts[i] : n.end;
        const part = { ...n, start: a, end: b, splitParent: n.editKey };
        if (i > 0) { part.editKey = ms(a); part.melisma = true; part.text = EN_DASH; }
        out.push(part);
        a = b;
      }
    }
    for (const [k, ad] of this.added) {
      out.push({
        start: ad.start, end: ad.end, midiRaw: ad.midi + ref / 100, originalMidiRaw: ad.midi + ref / 100, text: ad.text,
        editKey: k, splitParent: -1, userAdded: true, kind: 0, confidence: 1, spread: 0,
        melisma: false, octaveFixed: false, approximate: false, probableNoise: false,
      });
    }
    for (const n of out) {
      if (n.userAdded) continue;
      const tk = NoteEdits.findKey(this.timing, n.editKey);
      if (tk !== null) { [n.start, n.end] = this.timing.get(tk); n.retimed = true; }
      const xk = NoteEdits.findKey(this.text, n.editKey);
      if (xk !== null) { n.text = this.text.get(xk); n.textEdited = true; }
      const pk = NoteEdits.findKey(this.pitch, n.editKey);
      if (pk === null) continue;
      const m = this.pitch.get(pk);
      if (m === DELETED) { n.deleted = true; continue; }
      if (m === midiNote(n, ref)) continue;
      n.originalMidiRaw = n.midiRaw;
      n.midiRaw = m + ref / 100;
      n.edited = true;
    }
    out.sort((a, b) => a.start - b.start);
    resolveOverlaps(out);
    return out;
  }

  // ---- operaciones (mismas reglas que MelodizadorProcessor)
  setPitch(note, midi, ref) {
    midi = Math.max(0, Math.min(127, midi));
    const k = NoteEdits.keyOf(note);
    if (note.userAdded) { const ak = NoteEdits.findKey(this.added, k); if (ak !== null) this.added.get(ak).midi = midi; return; }
    const pk = NoteEdits.findKey(this.pitch, k); if (pk !== null) this.pitch.delete(pk);
    const analysisMidi = note.edited ? Math.round(note.originalMidiRaw - ref / 100) : midiNote(note, ref);
    if (midi !== analysisMidi) this.pitch.set(k, midi);
  }
  deleteNote(note) {
    const k = NoteEdits.keyOf(note);
    if (note.userAdded) { const ak = NoteEdits.findKey(this.added, k); if (ak !== null) this.added.delete(ak); return; }
    const pk = NoteEdits.findKey(this.pitch, k); if (pk !== null) this.pitch.delete(pk);
    this.pitch.set(k, DELETED);
  }
  restore(note) {
    const k = NoteEdits.keyOf(note);
    for (const m of [this.pitch, this.timing, this.text]) { const f = NoteEdits.findKey(m, k); if (f !== null) m.delete(f); }
  }
  split(note, t, ref) {
    if (t <= note.start + 0.03 || t >= note.end - 0.03) return;
    const k = NoteEdits.keyOf(note);
    if (note.userAdded) {
      const ak = NoteEdits.findKey(this.added, k); if (ak === null) return;
      const left = this.added.get(ak);
      this.added.set(ms(t), { ...left, start: t, text: EN_DASH });
      left.end = t;
      return;
    }
    if (note.retimed) {
      const tk = NoteEdits.findKey(this.timing, k); if (tk !== null) this.timing.get(tk)[1] = t;
      this.added.set(ms(t), { start: t, end: note.end, midi: midiNote(note, ref), text: EN_DASH });
      return;
    }
    const parent = note.splitParent >= 0 ? note.splitParent : k;
    if (!this.splits.has(parent)) this.splits.set(parent, []);
    this.splits.get(parent).push(t);
    const pk = NoteEdits.findKey(this.pitch, k);
    if (pk !== null) this.pitch.set(ms(t), this.pitch.get(pk));
  }
  unsplit(note) {
    if (note.splitParent < 0) return;
    const sk = NoteEdits.findKey(this.splits, note.splitParent); if (sk !== null) this.splits.delete(sk);
  }
  setTiming(note, start, end) {
    if (end - start < 0.03) return;
    const k = NoteEdits.keyOf(note);
    if (note.userAdded) { const ak = NoteEdits.findKey(this.added, k); if (ak !== null) Object.assign(this.added.get(ak), { start, end }); return; }
    const tk = NoteEdits.findKey(this.timing, k); if (tk !== null) this.timing.delete(tk);
    this.timing.set(k, [start, end]);
  }
  add(start, end, midi) {
    if (end - start < 0.03) return;
    this.added.set(ms(start), { start, end, midi: Math.max(0, Math.min(127, midi)), text: '' });
  }
  setText(note, text) {
    const k = NoteEdits.keyOf(note);
    if (note.userAdded) { const ak = NoteEdits.findKey(this.added, k); if (ak !== null) this.added.get(ak).text = text; return; }
    const xk = NoteEdits.findKey(this.text, k); if (xk !== null) this.text.delete(xk);
    this.text.set(k, text);
  }
}

// Monofonía (como Ableton al mover una nota encima de otra): manda la nota tocada a mano; la otra se recorta
// o, si casi no queda nada, se tapa (covered: no suena, no se dibuja, no se exporta).
function priority(n) {
  if (n.userAdded || n.retimed) return 2;
  if (n.edited || n.splitParent >= 0 || n.textEdited) return 1;
  return 0;
}
export function resolveOverlaps(v) {
  const minLen = 0.04, eps = 0.002;
  for (let i = 0; i < v.length; i++) {
    for (let j = i + 1; j < v.length && v[j].start < v[i].end - eps; j++) {
      const a = v[i], b = v[j];
      if (a.deleted || b.deleted || b.end <= a.start + eps) continue;
      const bWins = priority(b) > priority(a) || (priority(b) === priority(a) && b.start >= a.start);
      const win = bWins ? b : a, lose = bWins ? a : b;
      const left = win.start - lose.start, right = lose.end - win.end;
      if (left >= right && left >= minLen) lose.end = win.start;
      else if (right > left && right >= minLen) lose.start = win.end;
      else { lose.deleted = true; lose.covered = true; }
    }
  }
  v.sort((a, b) => a.start - b.start);
}
