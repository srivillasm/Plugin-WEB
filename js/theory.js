// Escala (port de src/analysis/Scale.h) y fase del metrónomo (port de bestTempoPhase en src/analysis/Tempo.h).

export const PC_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const MAJ = [1, 0, 1, 0, 1, 1, 0, 1, 0, 1, 0, 1], MIN = [1, 0, 1, 1, 0, 1, 0, 1, 1, 0, 1, 0];

export function makeScale(tonic, minor) {
  if (tonic < 0) return null;
  return {
    tonic, minor,
    contains(m) { const d = ((((m % 12) + 12) % 12) - tonic + 12) % 12; return (minor ? MIN : MAJ)[d] === 1; },
    isTonic(m) { return ((m % 12) + 12) % 12 === tonic; },
    label() { return `${PC_NAMES[tonic]} ${minor ? 'menor' : 'mayor'}`; },
    relative() { return `${PC_NAMES[minor ? (tonic + 3) % 12 : (tonic + 9) % 12]} ${minor ? 'mayor' : 'menor'}`; },
  };
}
export const scaleFromIndex = (i) => (i >= 0 && i < 24 ? makeScale(Math.floor(i / 2), i % 2 === 1) : null);

// notes: [[midi, duración]] → escala con más correlación con los perfiles de Krumhansl-Kessler
export function detectScale(notes) {
  const h = new Array(12).fill(0);
  let total = 0;
  for (const [m, d] of notes) if (d > 0) { h[((m % 12) + 12) % 12] += d; total += d; }
  if (total < 1) return null;
  const majP = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  const minP = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
  const corr = (prof, t) => {
    const mx = h.reduce((a, b) => a + b) / 12, my = prof.reduce((a, b) => a + b) / 12;
    let sxy = 0, sxx = 0, syy = 0;
    for (let i = 0; i < 12; i++) { const x = h[(i + t) % 12] - mx, y = prof[i] - my; sxy += x * y; sxx += x * x; syy += y * y; }
    return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : 0;
  };
  let best = { score: -2, tonic: -1, minor: false };
  for (let t = 0; t < 12; t++) for (const mi of [0, 1]) {
    const c = corr(mi ? minP : majP, t);
    if (c > best.score) best = { score: c, tonic: t, minor: mi === 1 };
  }
  return makeScale(best.tonic, best.minor);
}

// Fase (primer pulso) que mejor cae sobre los ataques para un BPM dado
export function bestTempoPhase(onsets, bpm) {
  if (!(bpm > 0) || !onsets.length) return 0;
  const period = 60 / bpm;
  let best = 0, bestScore = -1;
  for (let ph = 0; ph < period; ph += 0.005) {
    let s = 0;
    for (const [t, w] of onsets) {
      let d = (t - ph) % period; if (d < 0) d += period;
      d = Math.min(d, period - d);
      s += w * Math.exp(-0.5 * (d / 0.04) ** 2);
    }
    if (s > bestScore) { bestScore = s; best = ph; }
  }
  return best;
}
