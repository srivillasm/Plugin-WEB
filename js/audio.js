// Motor de audio (Web Audio). Reproduce la voz original + la guía (mismo timbre que el plugin: 4 armónicos)
// + el metrónomo, con ciclo (bucle) opcional. Las notas de la guía y los clics se programan por adelantado
// (planificador cada 25 ms con 150 ms de margen); al editar notas se reprograma al instante.

const LOOKAHEAD = 0.15, TICK_MS = 25;

export class Engine {
  constructor() {
    this.ctx = null;
    this.buffer = null;
    this.offset = 0;          // corrección del retardo del MP3 (solo si el navegador no lo quitó)
    this.duration = 0;
    this.notes = [];          // [{start, end, midi}] monofónicas, ordenadas
    this.refCents = 0;
    this.loop = { on: false, a: 0, b: 0 };
    this.metro = { on: false, bpm: 0, first: 0, bar: 4 };
    this.voiceLevel = 0.8; this.guideLevel = 0.5;
    this.playing = false;
    this.src = null;
    this.timer = null;
    this.guideNodes = []; this.metroNodes = [];
    this.keyVoice = null;
    this.onEnded = null;
  }

  // El AudioContext se crea/reanuda en un gesto del usuario (requisito de los navegadores, sobre todo iOS)
  ensure() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC({ latencyHint: 'interactive' });
      try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch { /* iOS: que suene aunque esté en silencio */ }
      const c = this.ctx;
      this.master = c.createGain();
      this.master.connect(c.destination);
      this.voiceGain = c.createGain(); this.voiceGain.gain.value = this.voiceLevel; this.voiceGain.connect(this.master);
      this.fade = c.createGain(); this.fade.connect(this.voiceGain);
      this.guideGain = c.createGain(); this.guideGain.gain.value = this.guideLevel; this.guideGain.connect(this.master);
      this.metroGain = c.createGain(); this.metroGain.gain.value = 0.6; this.metroGain.connect(this.master);
      this.keyGain = c.createGain(); this.keyGain.gain.value = Math.max(0.45, this.guideLevel); this.keyGain.connect(this.master);
      // timbre de la guía: armónicos 1, 0,4, 0,18, 0,08 (como GuideSynth.h)
      this.wave = c.createPeriodicWave(new Float32Array([0, 0, 0, 0, 0]), new Float32Array([0, 1, 0.4, 0.18, 0.08]));
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
    return this.ctx;
  }

  async setAudio(arrayBuffer, song) {
    this.stop();
    const c = this.ensure();
    this.buffer = await c.decodeAudioData(arrayBuffer.slice(0));
    this.duration = song.duration > 0 ? song.duration : this.buffer.duration;
    // Si el navegador no respetó la cabecera "gapless" del MP3, el audio viene corrido el retardo del codificador
    this.offset = this.buffer.duration - this.duration > 0.015 ? song.encoderDelay : 0;
    return this.buffer;
  }

  freq(midi) { return 440 * Math.pow(2, (midi + this.refCents / 100 - 69) / 12); }

  setLevels(voice, guide) {
    this.voiceLevel = voice; this.guideLevel = guide;
    if (this.ctx) {
      this.voiceGain.gain.setTargetAtTime(voice, this.ctx.currentTime, 0.01);
      this.guideGain.gain.setTargetAtTime(guide, this.ctx.currentTime, 0.01);
      this.keyGain.gain.setTargetAtTime(Math.max(0.45, guide), this.ctx.currentTime, 0.01);
    }
  }

  setNotes(list, refCents) {
    this.notes = list;
    this.refCents = refCents;
    if (this.playing) this.reschedule(true, false);
  }

  setMetronome(m) {
    this.metro = { ...m };
    if (this.playing) this.reschedule(false, true);
  }

  setLoop(on, a, b) {
    const wasOn = this.loop.on;
    const changed = on !== this.loop.on || a !== this.loop.a || b !== this.loop.b;
    const pos = this.position();
    this.loop = { on: on && b > a + 0.05, a, b };
    if (changed && this.playing && (this.loop.on || wasOn)) this.play(this.loop.on ? a : pos);
  }

  // ---- transporte
  play(from) {
    const c = this.ensure();
    if (!this.buffer) return;
    this.stopSources();
    let p0 = Math.max(0, from);
    if (this.loop.on && (p0 < this.loop.a || p0 >= this.loop.b)) p0 = this.loop.a;
    if (!this.loop.on && p0 >= this.duration - 0.05) p0 = 0;
    const t0 = c.currentTime + 0.06;
    this.t0 = t0; this.p0 = p0;
    const src = c.createBufferSource();
    src.buffer = this.buffer;
    if (this.loop.on) {
      src.loop = true;
      src.loopStart = this.loop.a + this.offset;
      src.loopEnd = this.loop.b + this.offset;
    }
    src.connect(this.fade);
    this.fade.gain.cancelScheduledValues(0);
    this.fade.gain.setValueAtTime(1, 0);
    src.start(t0, p0 + this.offset);
    this.src = src;
    this.playing = true;
    this.schedGuide = t0; this.schedMetro = t0; this.freshGuide = true;
    clearInterval(this.timer);
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.tick();
  }

  stop() {
    this.stopSources();
    this.playing = false;
    clearInterval(this.timer);
    this.timer = null;
  }

  stopSources() {
    if (this.src) { try { this.src.stop(); } catch { /* ya parado */ } this.src.disconnect(); this.src = null; }
    this.cancelNodes(this.guideNodes); this.guideNodes = [];
    this.cancelNodes(this.metroNodes); this.metroNodes = [];
  }

  cancelNodes(list) {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    for (const n of list) {
      if (n.t1 < now) continue;
      try {
        if (n.t0 > now) n.osc.stop();
        else { n.g.gain.cancelScheduledValues(now); n.g.gain.setTargetAtTime(0, now, 0.01); n.osc.stop(now + 0.08); }
      } catch { /* nodo ya terminado */ }
    }
  }

  // Posición en la canción (s) para un instante del AudioContext
  posAt(ct) {
    const e = Math.max(0, ct - this.t0);
    if (this.loop.on) {
      const L = this.loop.b - this.loop.a;
      return this.loop.a + (((this.p0 - this.loop.a) + e) % L);
    }
    return this.p0 + e;
  }
  position() { return this.playing && this.ctx ? this.posAt(this.ctx.currentTime) : -1; }

  // Reprograma desde ya (notas editadas / metrónomo cambiado mientras suena)
  reschedule(guide, metro) {
    const now = this.ctx.currentTime;
    if (guide) { this.cancelNodes(this.guideNodes); this.guideNodes = this.guideNodes.filter((n) => n.t1 < now); this.schedGuide = Math.max(now + 0.01, this.t0); this.freshGuide = true; }
    if (metro) { this.cancelNodes(this.metroNodes); this.metroNodes = this.metroNodes.filter((n) => n.t1 < now); this.schedMetro = Math.max(now + 0.01, this.t0); }
    this.tick();
  }

  // Tramos de canción que caen en [c0, c1) del reloj de audio, con la vuelta del ciclo
  segments(c0, c1) {
    const out = [];
    let ct = c0, s = this.posAt(c0);
    for (let guard = 0; ct < c1 - 1e-6 && guard < 64; guard++) {
      if (!this.loop.on) { out.push({ ct, s, e: s + (c1 - ct), wrap: false }); break; }
      const e = Math.min(this.loop.b, s + (c1 - ct));
      const wrap = e >= this.loop.b - 1e-9;
      out.push({ ct, s, e, wrap });
      if (!wrap) break;
      ct += e - s;
      s = this.loop.a;
    }
    return out;
  }

  tick() {
    if (!this.playing) return;
    const c = this.ctx, now = c.currentTime, until = now + LOOKAHEAD;
    if (!this.loop.on && this.posAt(now) >= this.duration) { this.stop(); this.onEnded?.(); return; }

    if (this.schedGuide < until) {
      let fresh = this.freshGuide;
      for (const seg of this.segments(this.schedGuide, until)) {
        this.scheduleGuide(seg, fresh);
        fresh = false;
        if (seg.wrap) {
          const w = seg.ct + (seg.e - seg.s);
          // fundido de 6 ms en la vuelta del ciclo (sin chasquido)
          this.fade.gain.setValueAtTime(1, Math.max(now, w - 0.006));
          this.fade.gain.linearRampToValueAtTime(0, w);
          this.fade.gain.linearRampToValueAtTime(1, w + 0.006);
          fresh = true;
        }
      }
      this.freshGuide = false;
      this.schedGuide = until;
    }
    if (this.schedMetro < until) {
      for (const seg of this.segments(this.schedMetro, until)) this.scheduleMetro(seg);
      this.schedMetro = until;
    }
    const keep = now - 0.5;
    this.guideNodes = this.guideNodes.filter((n) => n.t1 > keep);
    this.metroNodes = this.metroNodes.filter((n) => n.t1 > keep);
  }

  scheduleGuide(seg, fresh) {
    const c = this.ctx;
    const end = this.loop.on ? this.loop.b : Infinity;
    for (const n of this.notes) {
      if (n.end <= seg.s) continue;
      if (n.start >= seg.e) break;
      const starts = n.start >= seg.s || (fresh && n.start < seg.s && n.end > seg.s + 0.02);
      if (!starts) continue;
      const s = Math.max(n.start, seg.s);
      const t0 = seg.ct + (s - seg.s);
      const t1 = seg.ct + (Math.min(n.end, end) - seg.s);
      if (t1 - t0 < 0.01) continue;
      const osc = c.createOscillator(), g = c.createGain();
      osc.setPeriodicWave(this.wave);
      osc.frequency.value = this.freq(n.midi);
      const peak = 0.35;
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(peak, t0 + 0.01);
      g.gain.setTargetAtTime(peak * 0.55, t0 + 0.01, 0.1);
      g.gain.setTargetAtTime(0, t1, 0.015);
      osc.connect(g).connect(this.guideGain);
      osc.start(t0);
      osc.stop(t1 + 0.12);
      this.guideNodes.push({ osc, g, t0, t1: t1 + 0.12 });
    }
  }

  scheduleMetro(seg) {
    const m = this.metro;
    if (!m.on || !(m.bpm >= 20)) return;
    const c = this.ctx, period = 60 / m.bpm;
    let k = Math.ceil((seg.s - m.first) / period - 1e-9);
    for (let t = m.first + k * period; t < seg.e; k++, t = m.first + k * period) {
      if (t < 0) continue;
      const ct = seg.ct + (t - seg.s);
      const accent = m.bar > 1 && (((k % m.bar) + m.bar) % m.bar) === 0;
      const osc = c.createOscillator(), g = c.createGain();
      osc.frequency.value = accent ? 1760 : 1320;
      g.gain.setValueAtTime(accent ? 0.55 : 0.4, ct);
      g.gain.exponentialRampToValueAtTime(0.0008, ct + 0.04);
      osc.connect(g).connect(this.metroGain);
      osc.start(ct);
      osc.stop(ct + 0.05);
      this.metroNodes.push({ osc, g, t0: ct, t1: ct + 0.05 });
    }
  }

  // ---- tecla del piano: suena sola mientras se mantiene
  keyOn(midi) {
    const c = this.ensure();
    this.keyOff();
    const osc = c.createOscillator(), g = c.createGain(), t = c.currentTime;
    osc.setPeriodicWave(this.wave);
    osc.frequency.value = this.freq(midi);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.35, t + 0.01);
    g.gain.setTargetAtTime(0.35 * 0.55, t + 0.01, 0.1);
    osc.connect(g).connect(this.keyGain);
    osc.start(t);
    this.keyVoice = { osc, g };
  }
  keyOff() {
    if (!this.keyVoice || !this.ctx) return;
    const { osc, g } = this.keyVoice, t = this.ctx.currentTime;
    g.gain.cancelScheduledValues(t);
    g.gain.setTargetAtTime(0, t, 0.02);
    osc.stop(t + 0.15);
    this.keyVoice = null;
  }
}
