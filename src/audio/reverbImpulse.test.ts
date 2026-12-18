import { describe, expect, it } from 'vitest';
import { createReverbImpulseResponse } from './reverbImpulse';

// ---------------------------------------------------------------------------
// Lightweight AudioContext / AudioBuffer mock (the generator only needs createBuffer)
// ---------------------------------------------------------------------------

class MockAudioBuffer {
  readonly numberOfChannels: number;
  readonly length: number;
  readonly sampleRate: number;
  readonly duration: number;
  private readonly channels: Float32Array[];

  constructor(numberOfChannels: number, length: number, sampleRate: number) {
    this.numberOfChannels = numberOfChannels;
    this.length = length;
    this.sampleRate = sampleRate;
    this.duration = sampleRate > 0 ? length / sampleRate : 0;
    this.channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }

  getChannelData(channel: number): Float32Array {
    const data = this.channels[channel];
    if (!data) throw new Error(`Invalid channel ${channel}`);
    return data;
  }
}

function createMockContext(sampleRate = 48000): AudioContext {
  return {
    sampleRate,
    createBuffer(numberOfChannels: number, length: number, sr: number) {
      return new MockAudioBuffer(numberOfChannels, length, sr);
    },
  } as unknown as AudioContext;
}

function createImpulse(
  decaySec: number,
  preDelayMs?: number,
  dampingHz?: number,
  sampleRate = 48000
): AudioBuffer {
  return createReverbImpulseResponse(
    createMockContext(sampleRate),
    decaySec,
    preDelayMs,
    dampingHz
  );
}

function sumSquares(data: Float32Array, start: number, end: number): number {
  let sum = 0;
  const from = Math.max(0, start);
  const to = Math.min(data.length, end);
  for (let i = from; i < to; i++) sum += data[i] * data[i];
  return sum;
}

function pearsonCorrelation(a: Float32Array, b: Float32Array): number {
  const n = Math.min(a.length, b.length);
  let dot = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < n; i++) {
    dot += a[i] * b[i];
    aa += a[i] * a[i];
    bb += b[i] * b[i];
  }
  if (aa <= 0 || bb <= 0) return 0;
  return dot / Math.sqrt(aa * bb);
}

/** Ratio of first-difference energy (HF emphasis) to signal energy. */
function highFrequencyRatio(data: Float32Array, start: number, length: number): number {
  let signal = 0;
  let diff = 0;
  for (let i = 0; i < length; i++) {
    const idx = start + i;
    const x = data[idx];
    signal += x * x;
    if (i > 0) {
      const d = x - data[idx - 1];
      diff += d * d;
    }
  }
  return signal > 0 ? diff / signal : 0;
}

// ---------------------------------------------------------------------------
// Basic buffer contract & determinism
// ---------------------------------------------------------------------------

describe('createReverbImpulseResponse — buffer contract', () => {
  it('returns a stereo buffer of finite, deterministic samples for identical params', () => {
    const sr = 48000;
    const a = createImpulse(1.8, 28, 6200, sr);
    const b = createImpulse(1.8, 28, 6200, sr);

    expect(a.numberOfChannels).toBe(2);
    expect(a.sampleRate).toBe(sr);
    expect(a.length).toBe(Math.round(0.028 * sr) + Math.floor(1.8 * sr) + 1);

    for (let ch = 0; ch < 2; ch++) {
      const da = a.getChannelData(ch);
      const db = b.getChannelData(ch);
      expect(da.length).toBe(a.length);
      let allFinite = true;
      let allEqual = true;
      for (let i = 0; i < da.length; i++) {
        if (!Number.isFinite(da[i])) allFinite = false;
        if (da[i] !== db[i]) allEqual = false;
      }
      expect(allFinite).toBe(true);
      expect(allEqual).toBe(true);
    }

    // L and R are not identical copies.
    const l = a.getChannelData(0);
    const r = a.getChannelData(1);
    let differing = 0;
    for (let i = 0; i < l.length; i++) {
      if (l[i] !== r[i]) differing++;
    }
    expect(differing).toBeGreaterThan(l.length * 0.5);
  });

  it('leaves the pre-delay region completely silent and uses ~28 ms by default', () => {
    const sr = 48000;
    const buffer = createReverbImpulseResponse(createMockContext(sr), 1.5);
    const preDelaySamples = Math.round(0.028 * sr);
    const left = buffer.getChannelData(0);
    const right = buffer.getChannelData(1);

    expect(sumSquares(left, 0, preDelaySamples)).toBe(0);
    expect(sumSquares(right, 0, preDelaySamples)).toBe(0);
    expect(sumSquares(left, preDelaySamples, left.length)).toBeGreaterThan(0);
    expect(sumSquares(right, preDelaySamples, right.length)).toBeGreaterThan(0);

    // Custom pre-delay is respected too.
    const longer = createImpulse(1.0, 45, 6000, sr);
    const longerPre = Math.round(0.045 * sr);
    expect(sumSquares(longer.getChannelData(0), 0, longerPre)).toBe(0);
    expect(sumSquares(longer.getChannelData(1), 0, longerPre)).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Stereo width / mono compatibility
// ---------------------------------------------------------------------------

describe('createReverbImpulseResponse — stereo plate image', () => {
  it('decorrelates L/R widely while staying mono-compatible', () => {
    const sr = 48000;
    const buffer = createImpulse(2.4, 28, 6200, sr);
    const left = buffer.getChannelData(0);
    const right = buffer.getChannelData(1);

    const corr = pearsonCorrelation(left, right);
    expect(Math.abs(corr)).toBeLessThan(0.35);

    // Both sides carry comparable energy.
    const eL = sumSquares(left, 0, left.length);
    const eR = sumSquares(right, 0, right.length);
    expect(eL / eR).toBeGreaterThan(0.8);
    expect(eL / eR).toBeLessThan(1.25);

    // Mono fold-down (L + R) does not cancel: its energy is at least ~90% of the sum.
    let monoEnergy = 0;
    for (let i = 0; i < left.length; i++) {
      const sum = left[i] + right[i];
      monoEnergy += sum * sum;
    }
    expect(monoEnergy).toBeGreaterThan(0.9 * (eL + eR));
  });
});

// ---------------------------------------------------------------------------
// Decay shape and high-frequency damping
// ---------------------------------------------------------------------------

describe('createReverbImpulseResponse — decay character', () => {
  it('decays monotonically through the tail (early > mid > late energy)', () => {
    const sr = 48000;
    const decay = 2.4;
    const buffer = createImpulse(decay, 28, 6200, sr);
    const left = buffer.getChannelData(0);
    const right = buffer.getChannelData(1);
    const pre = Math.round(0.028 * sr);
    const tail = Math.floor(decay * sr);
    const third = Math.floor(tail / 3);

    for (const data of [left, right]) {
      const early = sumSquares(data, pre, pre + third);
      const mid = sumSquares(data, pre + third, pre + 2 * third);
      const late = sumSquares(data, pre + 2 * third, pre + tail);
      expect(early).toBeGreaterThan(mid);
      expect(mid).toBeGreaterThan(late);
      expect(late).toBeGreaterThan(0);
    }
  });

  it('progressively darkens the tail: late high-frequency energy ratio < early', () => {
    const sr = 48000;
    const decay = 2.5;
    const buffer = createImpulse(decay, 28, 6200, sr);
    const pre = Math.round(0.028 * sr);
    const tail = Math.floor(decay * sr);
    const windowLength = Math.round(0.08 * sr);

    for (let ch = 0; ch < 2; ch++) {
      const data = buffer.getChannelData(ch);
      const earlyStart = pre + Math.round(0.04 * sr);
      const lateStart = pre + Math.round(0.65 * tail);
      const earlyRatio = highFrequencyRatio(data, earlyStart, windowLength);
      const lateRatio = highFrequencyRatio(data, lateStart, windowLength);

      expect(earlyRatio).toBeGreaterThan(0);
      expect(lateRatio).toBeGreaterThan(0);
      expect(lateRatio).toBeLessThan(earlyRatio * 0.75);
    }
  });

  it('keeps per-channel energy consistent across decay times from 0.3s to 6.0s', () => {
    const decays = [0.3, 1.2, 3.0, 6.0];
    const energies: number[] = [];
    for (const decay of decays) {
      const buffer = createImpulse(decay, 28, 6200, 48000);
      const left = buffer.getChannelData(0);
      const right = buffer.getChannelData(1);
      const eL = sumSquares(left, 0, left.length);
      const eR = sumSquares(right, 0, right.length);
      expect(eL).toBeGreaterThan(0.5);
      expect(eR).toBeGreaterThan(0.5);
      energies.push((eL + eR) / 2);
    }
    const min = Math.min(...energies);
    const max = Math.max(...energies);
    expect(max / min).toBeLessThan(1.2);
  });
});

// ---------------------------------------------------------------------------
// Performance & robustness
// ---------------------------------------------------------------------------

describe('createReverbImpulseResponse — performance & edge cases', () => {
  it('generates a typical large plate IR quickly', () => {
    const start = performance.now();
    const buffer = createImpulse(1.8, 28, 6200, 48000);
    const elapsedMs = performance.now() - start;
    expect(buffer.length).toBeGreaterThan(48000);
    expect(elapsedMs).toBeLessThan(500);
  });

  it('handles extreme and invalid inputs safely', () => {
    const cases: Array<{
      decay: number;
      preDelay?: number;
      damping?: number;
      sampleRate?: number;
    }> = [
      { decay: Number.NaN },
      { decay: Number.POSITIVE_INFINITY },
      { decay: -5 },
      { decay: 0 },
      { decay: 1e6 },
      { decay: 0.1, preDelay: -100, damping: -1000, sampleRate: 44100 },
      { decay: 2, preDelay: Number.NaN, damping: Number.NaN, sampleRate: 96000 },
      { decay: 2, preDelay: 1e6, damping: 1e9, sampleRate: 0 },
      { decay: 2, sampleRate: Number.NaN },
      { decay: 2, sampleRate: 8000 },
    ];

    for (const c of cases) {
      const ctx = createMockContext(c.sampleRate ?? 48000);
      const buffer = createReverbImpulseResponse(ctx, c.decay, c.preDelay, c.damping);
      expect(buffer.numberOfChannels).toBe(2);
      expect(buffer.length).toBeGreaterThanOrEqual(2);
      expect(Number.isFinite(buffer.sampleRate)).toBe(true);
      for (let ch = 0; ch < 2; ch++) {
        const data = buffer.getChannelData(ch);
        let allFinite = true;
        for (let i = 0; i < data.length; i++) {
          if (!Number.isFinite(data[i])) allFinite = false;
        }
        expect(allFinite, `case ${JSON.stringify(c)} ch${ch}`).toBe(true);
      }
      if (Number.isFinite(c.decay) && c.decay > 0) {
        const data = buffer.getChannelData(0);
        expect(sumSquares(data, 0, data.length)).toBeGreaterThan(0);
      }
    }
  });
});
