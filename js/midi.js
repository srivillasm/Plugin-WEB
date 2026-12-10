// .mid de la melodía (como MidiExport del plugin): SMF tipo 1, PPQ 960, tempo dado, nota por nota con la sílaba
// como evento Lyric (0x05). Tiempo 0 = inicio de la toma.

const PPQ = 960;

function vlq(n) {
  const bytes = [n & 0x7f];
  while ((n >>= 7) > 0) bytes.unshift((n & 0x7f) | 0x80);
  return bytes;
}
function textEvent(type, s) {
  const b = [...new TextEncoder().encode(s)];
  return [0xff, type, ...vlq(b.length), ...b];
}
function chunk(id, data) {
  const n = data.length;
  return [...id].map((c) => c.charCodeAt(0)).concat([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255], data);
}

// notes: [{start, end, midi, text}] (sin quitadas), bpm: tempo para pasar segundos a ticks
export function buildMidi(notes, bpm, trackName) {
  const tick = (s) => Math.max(0, Math.round((s * bpm / 60) * PPQ));
  const us = Math.round(60000000 / bpm);
  const tempoTrack = [
    0, 0xff, 0x51, 3, (us >> 16) & 255, (us >> 8) & 255, us & 255,
    0, 0xff, 0x58, 4, 4, 2, 24, 8,
    0, 0xff, 0x2f, 0,
  ];
  const ev = [];
  const sorted = [...notes].sort((a, b) => a.start - b.start);
  sorted.forEach((n, i) => {
    let on = tick(n.start), off = tick(n.end);
    const next = sorted[i + 1];
    if (next && tick(next.start) <= off) off = Math.max(on + 1, tick(next.start) - 1); // notas pegadas: separadas 1 tick
    if (off <= on) off = on + 1;
    if (n.text) ev.push({ t: on, order: 0, bytes: textEvent(0x05, n.text) });
    ev.push({ t: on, order: 1, bytes: [0x90, n.midi & 127, 100] });
    ev.push({ t: off, order: -1, bytes: [0x80, n.midi & 127, 0] });
  });
  ev.sort((a, b) => a.t - b.t || a.order - b.order);
  const track = [...[0, ...textEvent(0x03, trackName || 'Melodía')]];
  let last = 0;
  for (const e of ev) { track.push(...vlq(e.t - last), ...e.bytes); last = e.t; }
  track.push(0, 0xff, 0x2f, 0);
  const header = chunk('MThd', [0, 1, 0, 2, (PPQ >> 8) & 255, PPQ & 255]);
  return new Uint8Array([...header, ...chunk('MTrk', tempoTrack), ...chunk('MTrk', track)]);
}
