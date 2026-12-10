// Piano roll en <canvas> (mismo dibujo y gestos que el PianoRollView del plugin), con soporte táctil.
// Ratón:  rueda = tiempo · Ctrl+rueda = zoom · Shift+rueda = notas · Alt+rueda = zoom vertical · arrastrar hueco = mover vista
//         arrastrar nota = moverla (arriba/abajo altura, lados tiempo) · bordes = estirar (o mover el corte entre dos pegadas)
//         clic derecho = menú · doble clic en hueco = nota nueva · doble clic en nota editada = restaurar
// Táctil: un dedo = mover vista · dos dedos = zoom · tocar nota = seleccionarla (luego arrastrarla la mueve)
//         mantener pulsado = menú · doble toque en hueco = nota nueva
// Teclado del piano: pulsar = suena esa nota. Regla: tocar = reproducir desde ahí · arrastrar = tramo del ciclo.

import { midiNote, centsOff } from './edits.js';

const C = {
  bg: '#1b1e24', blackRow: '#171a1f', line: '#262a32', cLine: '#353a44', keyWhite: '#c9ced6', keyBlack: '#2a2e36',
  text: '#d8dce3', dim: '#7d8590', wave: 'rgba(90,98,112,0.22)', pitch: '#4fc3a1', loop: '#6fd3ff', host: '#6fd3ff',
};
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const noteName = (m) => NAMES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 2); // Ableton: 60 = C3
const isBlack = (m) => [1, 3, 6, 8, 10].includes(((m % 12) + 12) % 12);
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

export class PianoRoll {
  constructor(canvas, app) {
    this.cv = canvas;
    this.g = canvas.getContext('2d');
    this.app = app;
    this.view = { start: 0, len: 10, low: 48, high: 76 };
    this.hover = null;
    this.gesture = null;
    this.pointers = new Map();
    this.lastTap = { t: 0, x: 0, y: 0 };
    this.dirty = true;
    this.envelope = null; this.envRate = 0;
    new ResizeObserver(() => this.resize()).observe(canvas);
    canvas.addEventListener('pointerdown', (e) => this.down(e));
    canvas.addEventListener('pointermove', (e) => this.move(e));
    canvas.addEventListener('pointerup', (e) => this.up(e));
    canvas.addEventListener('pointercancel', (e) => this.cancel(e));
    canvas.addEventListener('pointerleave', () => { this.hover = null; this.app.hoverInfo(''); this.redraw(); });
    canvas.addEventListener('wheel', (e) => this.wheel(e), { passive: false });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    this.resize();
    const loop = () => { if (this.dirty || this.app.isPlaying()) { this.dirty = false; this.draw(); } requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
  }

  redraw() { this.dirty = true; }

  resize() {
    const r = this.cv.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    this.w = r.width; this.h = r.height;
    this.cv.width = Math.round(r.width * dpr); this.cv.height = Math.round(r.height * dpr);
    this.g.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.keyW = r.width < 600 ? 40 : 52;
    this.redraw();
  }

  get ruler() { return 24; }
  get lane() { return 28; }
  plot() { return { x: this.keyW, y: this.ruler, w: this.w - this.keyW, h: this.h - this.ruler - this.lane }; }
  xOf(t) { const p = this.plot(); return p.x + ((t - this.view.start) / this.view.len) * p.w; }
  tOf(x) { const p = this.plot(); return this.view.start + ((x - p.x) / p.w) * this.view.len; }
  yOf(m) { const p = this.plot(); return p.y + p.h - ((m - this.view.low) / (this.view.high - this.view.low)) * p.h; }
  mOf(y) { const p = this.plot(); return this.view.low + ((p.y + p.h - y) / p.h) * (this.view.high - this.view.low); }
  inPlot(x, y) { const p = this.plot(); return x >= p.x && x < p.x + p.w && y >= p.y && y < p.y + p.h; }

  setEnvelope(buffer, offset) {
    const d = buffer.getChannelData(0), block = 256, sr = buffer.sampleRate, skip = Math.round(offset * sr);
    const n = Math.max(0, Math.floor((d.length - skip) / block));
    const env = new Float32Array(n);
    let peak = 1e-6;
    for (let i = 0; i < n; i++) {
      let m = 0;
      for (let k = skip + i * block, e = k + block; k < e; k++) { const v = Math.abs(d[k]); if (v > m) m = v; }
      env[i] = m; if (m > peak) peak = m;
    }
    for (let i = 0; i < n; i++) env[i] /= peak;
    this.envelope = env; this.envRate = sr / block;
  }

  fitAll() {
    const song = this.app.song;
    this.view.start = 0;
    this.view.len = song ? song.duration : 10;
    const ref = this.app.ref();
    const mids = [];
    if (song) for (const m of song.pitch.midi) if (m > 0) mids.push(m - ref / 100);
    if (mids.length > 20) {
      mids.sort((a, b) => a - b);
      const lo = mids[Math.floor(mids.length * 0.03)], hi = mids[Math.floor(mids.length * 0.97)];
      const c = (lo + hi) / 2, span = Math.max(this.w < 600 ? 18 : 24, hi - lo + 6);
      this.view.low = c - span / 2; this.view.high = c + span / 2;
    }
    this.clampView();
    this.redraw();
  }

  // Vista de unos segundos alrededor de t (para empezar cómodo en el celular)
  focus(t, seconds) {
    this.view.len = seconds;
    this.view.start = t - seconds * 0.1;
    this.clampView();
    this.redraw();
  }

  clampView() {
    const maxLen = Math.max(1, this.app.song ? this.app.song.duration : 10);
    this.view.len = clamp(this.view.len, 0.25, maxLen);
    this.view.start = clamp(this.view.start, 0, Math.max(0, maxLen - this.view.len));
    const span = clamp(this.view.high - this.view.low, 6, 96);
    this.view.low = clamp(this.view.low, 12, 120 - span);
    this.view.high = this.view.low + span;
  }

  // Seguir la reproducción: pasar página al 90 %
  follow(pos) {
    if (pos < 0 || this.gesture) return;
    if (pos < this.view.start || pos > this.view.start + this.view.len * 0.9) {
      this.view.start = pos - this.view.len * 0.1;
      this.clampView();
    }
  }

  // ---------------------------------------------------------------- dibujo
  draw() {
    const g = this.g, p = this.plot(), app = this.app;
    g.fillStyle = C.bg; g.fillRect(0, 0, this.w, this.h);
    if (!app.song) return;
    const pos = app.playPosition();
    if (pos >= 0 && app.followOn()) this.follow(pos);

    g.save(); g.beginPath(); g.rect(p.x, p.y, p.w, p.h); g.clip();
    this.drawGrid(g, p);
    this.drawBeats(g, p);
    this.drawLoopShade(g, p);
    this.drawWave(g, p);
    this.drawNotes(g, p);
    this.drawPitch(g);
    g.restore();

    g.save(); g.beginPath(); g.rect(p.x, p.y, p.w, p.h + this.lane); g.clip();
    this.drawLane(g, p);
    if (pos >= 0) this.drawPlayhead(g, p, pos, C.host);
    g.restore();

    this.drawKeys(g, p);
    this.drawRuler(g, p);
  }

  drawGrid(g, p) {
    const sc = this.app.scale();
    for (let m = Math.floor(this.view.low) - 1; m <= Math.ceil(this.view.high) + 1; m++) {
      const yt = this.yOf(m + 0.5), yb = this.yOf(m - 0.5);
      if (sc) {
        g.fillStyle = sc.isTonic(m) ? '#1e3532' : sc.contains(m) ? '#272c35' : '#111316';
        g.fillRect(p.x, yt, p.w, yb - yt);
      } else if (isBlack(m)) { g.fillStyle = C.blackRow; g.fillRect(p.x, yt, p.w, yb - yt); }
      g.fillStyle = m % 12 === 0 ? C.cLine : C.line;
      g.fillRect(p.x, Math.round(yb), p.w, 1);
    }
  }

  drawBeats(g, p) {
    const m = this.app.metro();
    if (!m.on || !(m.bpm >= 20)) return;
    const period = 60 / m.bpm;
    if (this.xOf(period) - this.xOf(0) < 4) return;
    const k0 = Math.floor((this.view.start - m.first) / period), k1 = Math.ceil((this.view.start + this.view.len - m.first) / period);
    for (let k = k0; k <= k1; k++) {
      const t = m.first + k * period;
      if (t < 0) continue;
      const bar = m.bar > 1 && (((k % m.bar) + m.bar) % m.bar) === 0;
      g.fillStyle = bar ? 'rgba(240,180,66,0.28)' : 'rgba(240,180,66,0.1)';
      g.fillRect(Math.round(this.xOf(t)), p.y, 1, p.h);
    }
  }

  loopRange() {
    const gs = this.gesture;
    if (gs && gs.type === 'ruler' && gs.selecting) return { a: Math.min(gs.t0, gs.t1), b: Math.max(gs.t0, gs.t1), on: true };
    if (gs && gs.type === 'loopEdge') return { a: gs.a, b: gs.b, on: this.app.cycleOn() };
    const l = this.app.loop();
    return l.b > l.a ? { a: l.a, b: l.b, on: this.app.cycleOn() } : null;
  }

  drawLoopShade(g, p) {
    const l = this.loopRange();
    if (!l) return;
    const x0 = this.xOf(l.a), x1 = this.xOf(l.b);
    g.fillStyle = l.on ? 'rgba(111,211,255,0.08)' : 'rgba(111,211,255,0.03)';
    g.fillRect(x0, p.y, x1 - x0, p.h);
    g.fillStyle = l.on ? 'rgba(111,211,255,0.5)' : 'rgba(138,145,156,0.3)';
    g.fillRect(Math.round(x0), p.y, 1, p.h); g.fillRect(Math.round(x1), p.y, 1, p.h);
  }

  drawWave(g, p) {
    if (!this.envelope) return;
    const mid = p.y + p.h / 2, half = p.h * 0.35, cols = Math.floor(p.w), env = this.envelope;
    g.beginPath();
    g.moveTo(p.x, mid);
    const tops = new Float32Array(cols);
    for (let c = 0; c < cols; c++) {
      const b0 = Math.max(0, Math.floor(this.tOf(p.x + c) * this.envRate));
      const b1 = Math.min(env.length, Math.max(b0 + 1, Math.floor(this.tOf(p.x + c + 1) * this.envRate)));
      let m = 0;
      for (let b = b0; b < b1; b++) if (env[b] > m) m = env[b];
      tops[c] = m;
      g.lineTo(p.x + c, mid - m * half);
    }
    for (let c = cols - 1; c >= 0; c--) g.lineTo(p.x + c, mid + tops[c] * half);
    g.closePath();
    g.fillStyle = C.wave; g.fill();
  }

  drawPitch(g) {
    const song = this.app.song, ref = this.app.ref(), pm = song.pitch.midi, pd = song.pitch.db, hop = song.pitch.hop;
    const f0 = Math.max(0, Math.floor(this.view.start / hop) - 1), f1 = Math.min(pm.length - 1, Math.ceil((this.view.start + this.view.len) / hop) + 1);
    g.lineWidth = 2; g.lineCap = 'round';
    let prev = null;
    for (let f = f0; f <= f1; f++) {
      if (!(pm[f] > 0)) { prev = null; continue; }
      const m = pm[f] - ref / 100, x = this.xOf(f * hop), y = this.yOf(m);
      if (prev && Math.abs(m - prev.m) < 1.5) {
        const a = 0.25 + 0.75 * (clamp(pd[f], -40, 0) + 40) / 40;
        g.strokeStyle = `rgba(79,195,161,${a.toFixed(2)})`;
        g.beginPath(); g.moveTo(prev.x, prev.y); g.lineTo(x, y); g.stroke();
      }
      prev = { x, y, m };
    }
  }

  noteRect(n) {
    const q = midiNote(n, this.app.ref());
    const x0 = this.xOf(n.start), x1 = this.xOf(n.end);
    return { x: x0, y: this.yOf(q + 0.45), w: Math.max(2, x1 - x0 - 1), h: this.yOf(q - 0.45) - this.yOf(q + 0.45), q };
  }

  drawNotes(g, p) {
    const notes = this.app.notes, ref = this.app.ref(), sel = this.app.selected();
    const v0 = this.view.start, v1 = v0 + this.view.len;
    const hovered = this.hover && this.inPlot(this.hover.x, this.hover.y) ? this.noteAt(this.hover.x, this.hover.y) : -1;
    const rowH = p.h / (this.view.high - this.view.low);
    g.font = `${clamp(rowH * 0.7, 9, 13)}px system-ui, sans-serif`;
    g.textBaseline = 'middle';
    const rr = (r, rad) => { g.beginPath(); g.roundRect(r.x, r.y, r.w, r.h, rad); };
    const active = this.gesture && (this.gesture.idx ?? -1);
    for (let i = 0; i < notes.length; i++) {
      const n = notes[i];
      if (n.end < v0 || n.start > v1 || n.covered) continue;
      const r = this.noteRect(n);
      const hot = i === hovered || i === sel || i === active || (this.gesture && this.gesture.partner === i);
      let c = [63, 143, 120];
      if (n.kind === 1) c = [176, 122, 44];
      else if (n.kind === 2) c = [168, 72, 80];
      else if (n.kind === 4) c = [74, 80, 96];
      if (n.melisma) c = c.map((v) => Math.min(255, v + 40));
      if (n.deleted) {
        g.setLineDash([2, 3]); g.strokeStyle = `rgba(255,255,255,${hot ? 0.6 : 0.22})`; g.lineWidth = 1;
        rr(r, 3); g.stroke(); g.setLineDash([]);
        g.beginPath(); g.moveTo(r.x + 2, r.y + r.h / 2); g.lineTo(r.x + r.w - 2, r.y + r.h / 2); g.stroke();
        continue;
      }
      if (n.probableNoise && !n.edited) {
        g.fillStyle = `rgba(106,111,122,${hot ? 0.55 : 0.3})`; rr(r, 3); g.fill();
        g.save(); rr(r, 3); g.clip(); g.strokeStyle = 'rgba(255,255,255,0.18)'; g.lineWidth = 1;
        for (let x = r.x - r.h; x < r.x + r.w; x += 6) { g.beginPath(); g.moveTo(x, r.y + r.h); g.lineTo(x + r.h, r.y); g.stroke(); }
        g.restore();
        if (i === sel) { g.strokeStyle = '#fff'; g.lineWidth = 2; rr(r, 3); g.stroke(); }
        continue;
      }
      if (n.edited || n.userAdded || n.retimed || n.splitParent >= 0) c = [125, 107, 214];
      if (n.edited && hot) {
        // contorno punteado de donde la puso el análisis (solo al pasar por encima / seleccionada)
        const q0 = Math.round(n.originalMidiRaw - ref / 100);
        g.setLineDash([2, 3]); g.strokeStyle = 'rgba(255,255,255,0.35)'; g.lineWidth = 1;
        rr({ x: r.x, y: this.yOf(q0 + 0.45), w: r.w, h: r.h }, 3); g.stroke(); g.setLineDash([]);
      }
      const [cr, cg, cb] = hot ? c.map((v) => Math.min(255, v + 45)) : c;
      if (n.approximate) {
        g.fillStyle = `rgba(${cr},${cg},${cb},${hot ? 0.6 : 0.3})`; rr(r, 3); g.fill();
        g.setLineDash([3, 2.5]); g.strokeStyle = `rgb(${Math.min(255, cr + 90)},${Math.min(255, cg + 90)},${Math.min(255, cb + 90)})`; g.lineWidth = 1.2;
        rr(r, 3); g.stroke(); g.setLineDash([]);
      } else {
        g.fillStyle = `rgba(${cr},${cg},${cb},${hot ? 0.95 : 0.75})`; rr(r, 3); g.fill();
        g.strokeStyle = `rgba(${Math.min(255, cr + 80)},${Math.min(255, cg + 80)},${Math.min(255, cb + 80)},0.9)`; g.lineWidth = hot ? 1.6 : 0.8;
        rr(r, 3); g.stroke();
      }
      if (i === sel) { g.strokeStyle = '#ffffff'; g.lineWidth = 2; rr(r, 3); g.stroke(); }
      if (!n.edited) {
        const yr = this.yOf(r.q + centsOff(n, ref) / 100);
        g.fillStyle = 'rgba(255,255,255,0.45)'; g.fillRect(r.x + 2, Math.round(yr), Math.max(0, r.w - 4), 1);
      }
      let label = n.text || '';
      if (n.confidence < 0.5 && label && !n.melisma) label += '?';
      if (label && r.w > 14 && r.h > 8) {
        g.save(); g.beginPath(); g.rect(r.x + 3, r.y, r.w - 6, r.h); g.clip();
        g.fillStyle = 'rgba(255,255,255,0.95)'; g.fillText(label, r.x + 3, r.y + r.h / 2 + 0.5); g.restore();
      }
    }
  }

  drawLane(g, p) {
    const y = p.y + p.h, syl = this.app.song.syllables, v0 = this.view.start, v1 = v0 + this.view.len;
    g.fillStyle = '#15171c'; g.fillRect(p.x, y, p.w, this.lane);
    g.font = '12px system-ui, sans-serif'; g.textBaseline = 'middle';
    for (let i = 0; i < syl.length; i++) {
      const s = syl[i];
      if (s.end < v0 || s.start > v1) continue;
      const xs = this.xOf(s.start), xe = this.xOf(s.end);
      let col = s.phrase % 2 === 0 ? [79, 195, 161] : [111, 168, 220];
      if (s.kind === 1) col = [229, 165, 75]; else if (s.kind === 2) col = [224, 108, 117]; else if (s.kind === 4) col = [80, 85, 94];
      g.fillStyle = 'rgba(255,255,255,0.12)'; g.fillRect(Math.round(xs), p.y, 1, p.h);
      g.fillStyle = `rgba(${col},0.22)`; g.beginPath(); g.roundRect(xs + 1, y + 2, Math.max(1, xe - xs - 2), this.lane - 4, 3); g.fill();
      g.fillStyle = `rgba(${col},0.9)`; g.fillRect(this.xOf(s.nucleusStart), y + this.lane - 5, Math.max(1, this.xOf(s.nucleusEnd) - this.xOf(s.nucleusStart)), 2);
      let label = s.kind === 4 ? '·' : s.text || String(i + 1);
      if (s.confidence < 0.5 && s.text) label += '?';
      if (xe - xs > 10) {
        g.save(); g.beginPath(); g.rect(xs + 3, y, xe - xs - 6, this.lane); g.clip();
        g.fillStyle = 'rgba(232,235,240,0.95)'; g.fillText(label, xs + 4, y + this.lane / 2 - 1); g.restore();
      }
    }
  }

  drawPlayhead(g, p, t, col) {
    if (t < this.view.start || t > this.view.start + this.view.len) return;
    const x = this.xOf(t);
    g.fillStyle = col; g.fillRect(x - 1, p.y, 2, p.h + this.lane);
    g.beginPath(); g.moveTo(x - 6, p.y); g.lineTo(x + 6, p.y); g.lineTo(x, p.y + 8); g.fill();
  }

  drawKeys(g, p) {
    g.fillStyle = C.keyBlack; g.fillRect(0, p.y, this.keyW, p.h);
    g.save(); g.beginPath(); g.rect(0, p.y, this.keyW, p.h); g.clip();
    const rowH = p.h / (this.view.high - this.view.low), sc = this.app.scale(), down = this.gesture?.type === 'key' ? this.gesture.midi : -1;
    g.font = `${clamp(rowH * 0.8, 8, 12)}px system-ui, sans-serif`; g.textAlign = 'right'; g.textBaseline = 'middle';
    for (let m = Math.floor(this.view.low) - 1; m <= Math.ceil(this.view.high) + 1; m++) {
      const yt = this.yOf(m + 0.5), yb = this.yOf(m - 0.5), black = isBlack(m);
      g.fillStyle = m === down ? C.pitch : black ? C.keyBlack : C.keyWhite;
      g.fillRect(0, yt, black ? this.keyW * 0.62 : this.keyW, yb - yt);
      g.fillStyle = C.bg; g.fillRect(0, Math.round(yb), this.keyW, 1);
      if (sc && sc.contains(m)) { g.fillStyle = sc.isTonic(m) ? C.pitch : 'rgba(79,195,161,0.55)'; g.fillRect(this.keyW - 5, yt + 1, 5, yb - yt - 2); }
      if (m % 12 === 0 || rowH >= 13) { g.fillStyle = black ? C.dim : '#22252b'; g.fillText(noteName(m), this.keyW - 7, (yt + yb) / 2); }
    }
    g.restore(); g.textAlign = 'left';
  }

  drawRuler(g, p) {
    g.fillStyle = C.keyBlack; g.fillRect(0, 0, this.w, this.ruler);
    const target = (this.view.len * 80) / Math.max(1, p.w);
    const step = [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60].find((s) => s >= target) || 60;
    g.font = '11px system-ui, sans-serif'; g.textBaseline = 'middle';
    for (let t = Math.ceil(this.view.start / step) * step; t <= this.view.start + this.view.len; t += step) {
      const x = this.xOf(t);
      g.fillStyle = C.dim; g.fillRect(Math.round(x), this.ruler - 6, 1, 6);
      const mins = Math.floor(t / 60), secs = t - mins * 60;
      const label = mins > 0 ? `${mins}:${secs.toFixed(step < 1 ? 2 : 0).padStart(step < 1 ? 5 : 2, '0')}` : `${secs.toFixed(step < 1 ? 2 : 0)}s`;
      g.fillText(label, x + 3, this.ruler / 2);
    }
    const l = this.loopRange();
    if (l) {
      const x0 = Math.max(p.x, this.xOf(l.a)), x1 = Math.min(p.x + p.w, this.xOf(l.b));
      if (x1 > x0) {
        g.fillStyle = l.on ? 'rgba(111,211,255,0.6)' : 'rgba(138,145,156,0.35)';
        g.beginPath(); g.roundRect(x0, 2, x1 - x0, this.ruler - 4, 3); g.fill();
        g.fillStyle = 'rgba(255,255,255,0.9)';
        g.fillRect(this.xOf(l.a), 2, 2, this.ruler - 4); g.fillRect(this.xOf(l.b) - 2, 2, 2, this.ruler - 4);
        if (x1 - x0 > 70) { g.font = 'bold 11px system-ui, sans-serif'; g.textAlign = 'center'; g.fillText(l.on ? 'ciclo' : 'ciclo apagado', (x0 + x1) / 2, this.ruler / 2); g.textAlign = 'left'; }
      }
    }
    const mk = this.app.marker();
    if (mk >= this.view.start && mk <= this.view.start + this.view.len) {
      const x = this.xOf(mk);
      g.fillStyle = C.loop; g.beginPath(); g.moveTo(x - 6, 4); g.lineTo(x + 6, 4); g.lineTo(x, this.ruler - 2); g.fill();
    }
  }

  // ---------------------------------------------------------------- búsqueda
  noteAt(x, y) {
    const t = this.tOf(x), m = this.mOf(y), ref = this.app.ref(), ns = this.app.notes;
    for (let i = 0; i < ns.length; i++) {
      const n = ns[i];
      if (!n.covered && t >= n.start && t < n.end && Math.abs(m - midiNote(n, ref)) <= 0.5) return i;
    }
    return -1;
  }

  edgeAt(x, y, tol) {
    const m = this.mOf(y), ref = this.app.ref(), ns = this.app.notes;
    for (let i = 0; i < ns.length; i++) {
      const n = ns[i];
      if (n.deleted || Math.abs(m - midiNote(n, ref)) > 0.5) continue;
      const x0 = this.xOf(n.start), x1 = this.xOf(n.end);
      if (x1 - x0 < 14) continue;
      const left = Math.abs(x - x0) <= tol, right = Math.abs(x - x1) <= tol;
      if (!left && !right) continue;
      let partner = -1;
      for (let k = 0; k < ns.length; k++) {
        const o = ns[k];
        if (k === i || o.deleted) continue;
        if (left ? Math.abs(o.end - n.start) < 0.008 : Math.abs(o.start - n.end) < 0.008) { partner = k; break; }
      }
      return { idx: i, left, partner };
    }
    return null;
  }

  neighbourLimits(idx) {
    const ns = this.app.notes, n = ns[idx];
    let lo = 0, hi = this.app.song.duration;
    for (let k = 0; k < ns.length; k++) {
      const o = ns[k];
      if (k === idx || o.deleted) continue;
      if (o.end <= n.start + 1e-6) lo = Math.max(lo, o.end);
      else if (o.start >= n.end - 1e-6) hi = Math.min(hi, o.start);
    }
    return [lo, hi];
  }

  // ---------------------------------------------------------------- gestos
  pt(e) { const r = this.cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }

  down(e) {
    if (!this.app.song) return;
    this.cv.setPointerCapture(e.pointerId);
    const q = this.pt(e);
    this.pointers.set(e.pointerId, q);
    const touch = e.pointerType !== 'mouse';
    if (this.pointers.size === 2) { this.startPinch(); return; }
    if (this.pointers.size > 2) return;
    clearTimeout(this.longPress);
    const p = this.plot();
    const base = { x0: q.x, y0: q.y, t0ms: performance.now(), touch, moved: false, view: { ...this.view } };

    if (e.button === 2) { // clic derecho: menú de la nota
      const i = this.inPlot(q.x, q.y) ? this.noteAt(q.x, q.y) : -1;
      if (i >= 0) this.app.noteMenu(i, this.tOf(q.x), e.clientX, e.clientY);
      this.gesture = null;
      return;
    }
    if (q.x < this.keyW && q.y >= p.y && q.y < p.y + p.h) {
      const midi = clamp(Math.round(this.mOf(q.y)), 0, 127);
      this.gesture = { ...base, type: 'key', midi };
      this.app.keyOn(midi);
      this.redraw();
      return;
    }
    if (q.y < this.ruler && q.x >= this.keyW) {
      const l = this.app.loop(), tol = touch ? 14 : 6;
      if (l.b > l.a) {
        if (Math.abs(q.x - this.xOf(l.a)) <= tol) { this.gesture = { ...base, type: 'loopEdge', edge: 0, a: l.a, b: l.b }; return; }
        if (Math.abs(q.x - this.xOf(l.b)) <= tol) { this.gesture = { ...base, type: 'loopEdge', edge: 1, a: l.a, b: l.b }; return; }
      }
      const t = Math.max(0, this.tOf(q.x));
      this.gesture = { ...base, type: 'ruler', t0: t, t1: t, selecting: false };
      return;
    }
    if (!this.inPlot(q.x, q.y)) { this.gesture = { ...base, type: 'pan' }; return; }

    const sel = this.app.selected();
    const edge = this.edgeAt(q.x, q.y, touch ? 12 : 5);
    if (edge && !e.shiftKey && (!touch || edge.idx === sel || edge.partner === sel)) {
      const n = this.app.notes[edge.idx], pn = edge.partner >= 0 ? this.app.notes[edge.partner] : null;
      this.gesture = { ...base, type: 'resize', idx: edge.idx, left: edge.left, partner: edge.partner,
        s: n.start, e: n.end, ps: pn ? pn.start : 0, pe: pn ? pn.end : 0 };
      return;
    }
    const i = this.noteAt(q.x, q.y);
    if (i >= 0 && !this.app.notes[i].deleted && (!touch || i === sel)) {
      const n = this.app.notes[i];
      this.gesture = { ...base, type: 'move', idx: i, mode: e.shiftKey ? 'pitch' : 'undecided', s: n.start, e: n.end,
        startMidi: midiNote(n, this.app.ref()), midi: midiNote(n, this.app.ref()) };
      if (this.gesture.mode === 'pitch') this.app.previewStart(n);
    } else {
      this.gesture = { ...base, type: 'pan', idx: i };
    }
    if (touch) this.longPress = setTimeout(() => {
      if (this.gesture && !this.gesture.moved && this.gesture.type !== 'pinch') {
        const k = this.noteAt(q.x, q.y);
        if (k >= 0) { this.app.select(k); this.app.noteMenu(k, this.tOf(q.x), e.clientX, e.clientY); this.gesture = null; }
      }
    }, 520);
  }

  startPinch() {
    clearTimeout(this.longPress);
    if (this.gesture?.type === 'key') this.app.keyOff();
    if (this.gesture?.type === 'move' && this.gesture.mode === 'pitch') this.app.previewStop();
    const [a, b] = [...this.pointers.values()];
    this.gesture = { type: 'pinch', d0: Math.abs(a.x - b.x) || 1, dy0: Math.abs(a.y - b.y) || 1, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2,
      view: { ...this.view }, tc: this.tOf((a.x + b.x) / 2), mc: this.mOf((a.y + b.y) / 2), moved: true };
  }

  move(e) {
    const q = this.pt(e);
    if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, q);
    const gs = this.gesture;
    if (!gs) {
      if (e.pointerType === 'mouse') { this.hover = q; this.updateHover(q, e); this.redraw(); }
      return;
    }
    if (gs.type === 'pinch') { this.pinchMove(); return; }
    const dx = q.x - gs.x0, dy = q.y - gs.y0;
    if (!gs.moved && Math.hypot(dx, dy) > (gs.touch ? 8 : 4)) { gs.moved = true; clearTimeout(this.longPress); }
    if (e.pointerType === 'mouse') this.hover = q;
    const p = this.plot();
    switch (gs.type) {
      case 'key': {
        const midi = clamp(Math.round(this.mOf(q.y)), 0, 127);
        if (midi !== gs.midi) { gs.midi = midi; this.app.keyOn(midi); }
        break;
      }
      case 'loopEdge': {
        const t = Math.max(0, this.tOf(q.x));
        if (gs.edge === 0) gs.a = Math.min(t, gs.b - 0.15); else gs.b = Math.max(t, gs.a + 0.15);
        break;
      }
      case 'ruler':
        if (Math.abs(dx) >= 4) gs.selecting = true;
        gs.t1 = Math.max(0, this.tOf(q.x));
        break;
      case 'resize': {
        const t = Math.max(0, this.tOf(q.x)), ns = this.app.notes, n = ns[gs.idx];
        if (gs.partner >= 0) {
          const pn = ns[gs.partner];
          if (gs.left) { const c = clamp(t, gs.ps + 0.04, gs.e - 0.04); n.start = c; pn.end = c; }
          else { const c = clamp(t, gs.s + 0.04, gs.pe - 0.04); n.end = c; pn.start = c; }
        } else {
          n.start = gs.s; n.end = gs.e;
          const [lo, hi] = this.neighbourLimits(gs.idx);
          if (gs.left) n.start = clamp(t, lo, gs.e - 0.04); else n.end = clamp(t, gs.s + 0.04, hi);
        }
        break;
      }
      case 'move': {
        if (gs.mode === 'undecided') {
          if (Math.max(Math.abs(dx), Math.abs(dy)) < 5) break;
          gs.mode = Math.abs(dy) >= Math.abs(dx) ? 'pitch' : 'time';
          if (gs.mode === 'pitch') this.app.previewStart(this.app.notes[gs.idx]);
        }
        if (gs.mode === 'pitch') {
          const rowH = p.h / (this.view.high - this.view.low);
          const m = clamp(gs.startMidi + Math.round(-dy / rowH), 0, 127);
          if (m !== gs.midi) { gs.midi = m; this.app.editPitch(gs.idx, m); }
        } else {
          const n = this.app.notes[gs.idx];
          n.start = gs.s; n.end = gs.e;
          const [lo, hi] = this.neighbourLimits(gs.idx), len = gs.e - gs.s;
          const s = clamp(gs.s + (this.tOf(q.x) - this.tOf(gs.x0)), lo, Math.max(lo, hi - len));
          n.start = s; n.end = s + len;
        }
        break;
      }
      case 'pan': {
        if (!gs.moved) break;
        const span = gs.view.high - gs.view.low;
        this.view.start = gs.view.start - (dx / p.w) * gs.view.len;
        this.view.low = gs.view.low + (dy / p.h) * span;
        this.view.high = this.view.low + span;
        this.clampView();
        break;
      }
    }
    this.redraw();
  }

  pinchMove() {
    const gs = this.gesture;
    const [a, b] = [...this.pointers.values()];
    if (!a || !b) return;
    const p = this.plot();
    const d = Math.abs(a.x - b.x) || 1, dyy = Math.abs(a.y - b.y) || 1;
    const horiz = gs.d0 >= gs.dy0; // gesto más horizontal = zoom de tiempo; más vertical = zoom de notas
    const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
    if (horiz) {
      this.view.len = gs.view.len * clamp(gs.d0 / d, 0.05, 20);
      this.view.start = gs.tc - ((cx - p.x) / p.w) * this.view.len;
    } else {
      const span = clamp((gs.view.high - gs.view.low) * (gs.dy0 / dyy), 6, 96);
      this.view.low = gs.mc - ((p.y + p.h - cy) / p.h) * span;
      this.view.high = this.view.low + span;
    }
    this.clampView();
    this.redraw();
  }

  up(e) {
    this.pointers.delete(e.pointerId);
    clearTimeout(this.longPress);
    const gs = this.gesture;
    if (!gs) return;
    if (gs.type === 'pinch') { if (this.pointers.size === 0) this.gesture = null; return; }
    this.gesture = null;
    const q = this.pt(e);
    const tap = !gs.moved && performance.now() - gs.t0ms < 600;
    switch (gs.type) {
      case 'key': this.app.keyOff(); break;
      case 'loopEdge': this.app.setLoop(gs.a, gs.b); break;
      case 'ruler':
        if (gs.selecting && Math.abs(gs.t1 - gs.t0) >= 0.15) this.app.setLoop(Math.min(gs.t0, gs.t1), Math.max(gs.t0, gs.t1));
        else this.app.playFrom(gs.t0);
        break;
      case 'resize': {
        if (!gs.moved) { if (tap) this.tapPlot(q, gs); break; }
        const n = this.app.notes[gs.idx], pn = gs.partner >= 0 ? this.app.notes[gs.partner] : null;
        this.app.setTiming([[n, n.start, n.end], ...(pn ? [[pn, pn.start, pn.end]] : [])]);
        break;
      }
      case 'move':
        if (gs.mode === 'pitch') { this.app.previewStop(); break; }
        if (gs.mode === 'time') { const n = this.app.notes[gs.idx]; if (Math.abs(n.start - gs.s) > 1e-4) this.app.setTiming([[n, n.start, n.end]]); break; }
        if (tap) this.tapPlot(q, gs);
        break;
      case 'pan':
        if (tap && this.inPlot(q.x, q.y)) this.tapPlot(q, gs);
        break;
    }
    this.redraw();
  }

  cancel(e) {
    this.pointers.delete(e.pointerId);
    clearTimeout(this.longPress);
    const gs = this.gesture;
    if (gs?.type === 'key') this.app.keyOff();
    if (gs?.type === 'move' && gs.mode === 'pitch') this.app.previewStop();
    if (gs?.type === 'move' || gs?.type === 'resize') this.app.refreshNotes(); // deshacer lo arrastrado a medias
    this.gesture = null;
    this.redraw();
  }

  // Toque / clic sin arrastrar en la grilla: marcador + seleccionar nota; doble = nota nueva o restaurar
  tapPlot(q) {
    const now = performance.now();
    const dbl = now - this.lastTap.t < 350 && Math.hypot(q.x - this.lastTap.x, q.y - this.lastTap.y) < 20;
    this.lastTap = dbl ? { t: 0, x: 0, y: 0 } : { t: now, x: q.x, y: q.y };
    const i = this.noteAt(q.x, q.y), t = Math.max(0, this.tOf(q.x));
    if (dbl) {
      if (i >= 0) { const n = this.app.notes[i]; if ((n.edited || n.deleted || n.retimed || n.textEdited) && !n.userAdded) this.app.restore(i); }
      else this.app.addNoteAt(t, clamp(Math.round(this.mOf(q.y)), 0, 127));
      return;
    }
    this.app.setMarker(t);
    this.app.select(i);
  }

  wheel(e) {
    if (!this.app.song) return;
    e.preventDefault();
    const q = this.pt(e);
    const delta = (Math.abs(e.deltaY) > Math.abs(e.deltaX) ? -e.deltaY : e.deltaX) / (e.deltaMode === 1 ? 3 : 100);
    if (e.ctrlKey || e.metaKey) {
      const anchor = this.tOf(q.x), old = this.view.len;
      this.view.len *= Math.pow(0.8, delta * 1.5);
      this.clampView();
      this.view.start = anchor - (anchor - this.view.start) * (this.view.len / old);
    } else if (e.altKey) {
      const anchor = this.mOf(q.y), f = Math.pow(0.8, delta * 1.5);
      this.view.low = anchor - (anchor - this.view.low) * f;
      this.view.high = anchor + (this.view.high - anchor) * f;
    } else if (e.shiftKey) {
      this.view.low += delta * 2; this.view.high += delta * 2;
    } else {
      this.view.start -= delta * this.view.len * 0.1;
    }
    this.clampView();
    this.redraw();
  }

  zoomBy(f) {
    const c = this.view.start + this.view.len / 2;
    this.view.len *= f;
    this.clampView();
    this.view.start = c - this.view.len / 2;
    this.clampView();
    this.redraw();
  }

  updateHover(q, e) {
    const app = this.app, ref = app.ref();
    if (!this.inPlot(q.x, q.y)) {
      this.cv.style.cursor = q.x < this.keyW && q.y > this.ruler ? 'pointer' : 'default';
      app.hoverInfo(q.x < this.keyW ? 'Clic en una tecla = suena esa nota' : q.y < this.ruler ? 'Clic = reproducir desde ahí · arrastrar = tramo del ciclo' : '');
      return;
    }
    const t = this.tOf(q.x), edge = !e.shiftKey && this.edgeAt(q.x, q.y, 5), i = this.noteAt(q.x, q.y);
    this.cv.style.cursor = edge ? 'ew-resize' : i >= 0 ? 'grab' : 'default';
    let info = `${t.toFixed(2)} s`;
    const f = Math.round(t / app.song.pitch.hop), pm = app.song.pitch.midi;
    if (f >= 0 && f < pm.length && pm[f] > 0) {
      const m = pm[f] - ref / 100, near = Math.round(m), c = Math.round((m - near) * 100);
      info += `   ${noteName(near)} ${c >= 0 ? '+' : ''}${c}c`;
    }
    if (i >= 0) {
      const n = app.notes[i];
      info = n.deleted ? 'Nota quitada · doble clic o clic derecho = restaurar'
        : `Nota ${noteName(midiNote(n, ref))}` + (n.edited ? ` (editada; análisis ${noteName(Math.round(n.originalMidiRaw - ref / 100))})`
          : ` ${centsOff(n, ref) >= 0 ? '+' : ''}${Math.round(centsOff(n, ref))}c (±${Math.round(n.spread)}c)`) + `  ${(n.end - n.start).toFixed(2)} s`;
      if (n.text) info += `  “${n.text}”`;
      if (n.approximate) info += '  (aproximada)';
      if (n.probableNoise && !n.deleted) info += '  · probable ruido';
      const sc = app.scale();
      if (sc && !sc.contains(midiNote(n, ref))) info += '  (fuera de la escala)';
    }
    app.hoverInfo(info);
  }
}
