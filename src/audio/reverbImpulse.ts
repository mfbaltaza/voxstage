/**
 * Procedural Large Plate reverb impulse responses (EMT 140 / Lexicon Large
 * Plate character).
 *
 * A real steel plate has virtually no sparse "room slap": energy diffuses
 * almost instantly across a dense two-dimensional field of modes. This
 * generator models that behaviour without assets or network access:
 *
 *   1. Pre-delay keeps dry vocal consonants clear before the plate blooms.
 *   2. Independent deterministic noise per channel is passed through a
 *      cascade of short Schroeder allpass diffusers (with slightly different
 *      delay sets per side) so stereo bloom is dense, wide and free of
 *      discrete early-reflection slap-back.
 *   3. A small complementary cross-bleed couples the two sides like a real
 *      plate while keeping the sum L+R phase-coherent (mono compatible).
 *   4. The diffused signal is split into three complementary bands:
 *        - low  (< ~210 Hz): rolled off by a 140 Hz input high-pass and a
 *          slightly faster decay so vocal mud never accumulates;
 *        - mid  (~210 Hz – 2.9 kHz): full RT60 body with subtle inharmonic
 *          peaking resonances for smooth steel-plate modal shimmer;
 *        - high (> ~2.9 kHz): faster decay (~0.58x RT60) plus a time-varying
 *          low-pass that glides darker over the tail for a silky sheen.
 *   5. Output is normalised to a constant per-channel energy (not peak), so
 *      audible wet level stays consistent across decay times, with a gentle
 *      peak safety clamp.
 *
 * Every random value comes from a tiny xorshift32 PRNG seeded per channel,
 * so generation is deterministic and allocates nothing beyond the returned
 * AudioBuffer and a few hundred samples of allpass delay memory.
 */

const TWO_PI = Math.PI * 2;

/** Natural log of 1000: an exponential envelope with this rate falls 60 dB in 1 second. */
const LN_1000 = 6.907755278982137;

const DEFAULT_DECAY_SEC = 1.2;
const DEFAULT_PRE_DELAY_MS = 28;
const DEFAULT_DAMPING_HZ = 6200;

const MIN_DECAY_SEC = 0.1;
const MAX_DECAY_SEC = 8;
const MIN_PRE_DELAY_MS = 0;
const MAX_PRE_DELAY_MS = 200;

/** Target energy (sum of squares) per channel: convolution keeps wet RMS ~= send RMS. */
const TARGET_ENERGY_PER_CHANNEL = 1.0;
const PEAK_CEILING = 0.95;

// ---- Plate anatomy ----
const INPUT_HIGHPASS_HZ = 140;
const LOW_SPLIT_HZ = 210;
const HIGH_SPLIT_HZ = 2900;
const HIGH_SPLIT_DAMPING_RATIO = 0.72;
/** Low band decays a little faster than the mids to keep the bottom tight. */
const LOW_DECAY_RATIO = 0.85;
/** High band RT60 is ~0.58x the mid RT60: smooth, expensive high-frequency damping. */
const HIGH_DECAY_RATIO = 0.58;
/** Final high-band damping cutoff as a fraction of the initial damping cutoff. */
const DARK_DAMPING_RATIO = 0.3;
/** Raised-cosine bloom duration: fast, dense diffusion with zero graininess. */
const BLOOM_SEC = 0.011;

/** Schroeder allpass diffusion stages (ms) — deliberately slightly different for L/R. */
const DIFFUSER_DELAYS_MS: readonly (readonly number[])[] = [
  [0.71, 1.13, 1.79, 2.63, 3.79],
  [0.79, 1.27, 1.97, 2.91, 4.13],
];
const DIFFUSER_GAINS: readonly number[] = [0.62, 0.58, 0.55, 0.52, 0.48];

/** Gentle inharmonic modal peaks for subtle steel-plate shimmer (no harsh ringing). */
const MODAL_PEAKS: readonly { freq: number; q: number; gainDb: number }[] = [
  { freq: 430, q: 3.8, gainDb: 2.0 },
  { freq: 1120, q: 4.5, gainDb: 2.2 },
  { freq: 2380, q: 5.0, gainDb: 1.8 },
];

/** Complementary stereo cross-bleed (keeps L+R sum unity and mono compatible). */
const CROSS_BLEED = 0.06;
const SELF_GAIN = 1 - CROSS_BLEED;

interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Small deterministic xorshift32 PRNG so each stereo channel always gets the
 * same reverb character for a given seed (and the two channels never correlate).
 */
function createNoiseSource(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return (state / 0xffffffff) * 2 - 1;
  };
}

function safeCutoff(freq: number, sampleRate: number): number {
  return clamp(freq, 10, sampleRate * 0.45);
}

/** RBJ 2nd-order Butterworth high-pass section. */
function makeHighpass(freqHz: number, q: number, sampleRate: number): BiquadCoeffs {
  const f = safeCutoff(freqHz, sampleRate);
  const w0 = (TWO_PI * f) / sampleRate;
  const cosw = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  return {
    b0: ((1 + cosw) / 2) / a0,
    b1: (-(1 + cosw)) / a0,
    b2: ((1 + cosw) / 2) / a0,
    a1: (-2 * cosw) / a0,
    a2: (1 - alpha) / a0,
  };
}

/** RBJ 2nd-order low-pass section. */
function makeLowpass(freqHz: number, q: number, sampleRate: number): BiquadCoeffs {
  const f = safeCutoff(freqHz, sampleRate);
  const w0 = (TWO_PI * f) / sampleRate;
  const cosw = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  return {
    b0: ((1 - cosw) / 2) / a0,
    b1: (1 - cosw) / a0,
    b2: ((1 - cosw) / 2) / a0,
    a1: (-2 * cosw) / a0,
    a2: (1 - alpha) / a0,
  };
}

/** RBJ peaking EQ section (used at low gain for smooth modal colour). */
function makePeaking(freqHz: number, q: number, gainDb: number, sampleRate: number): BiquadCoeffs {
  const f = safeCutoff(freqHz, sampleRate);
  const w0 = (TWO_PI * f) / sampleRate;
  const cosw = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const A = Math.pow(10, gainDb / 40);
  const a0 = 1 + alpha / A;
  return {
    b0: (1 + alpha * A) / a0,
    b1: (-2 * cosw) / a0,
    b2: (1 - alpha * A) / a0,
    a1: (-2 * cosw) / a0,
    a2: (1 - alpha / A) / a0,
  };
}

/**
 * Fill `offset .. offset + tailSamples - 1` with a diffused noise burst: a
 * cascade of Schroeder allpass stages spreads the excitation into an
 * instant, dense bloom with no discrete reflections.
 */
function writeDiffusedTail(
  out: Float32Array,
  offset: number,
  tailSamples: number,
  sampleRate: number,
  seed: number,
  delaysMs: readonly number[],
  gains: readonly number[]
): void {
  const noise = createNoiseSource(seed);
  const stageCount = delaysMs.length;
  const buffers: Float32Array[] = [];
  const lengths = new Int32Array(stageCount);
  const cursors = new Int32Array(stageCount);

  for (let k = 0; k < stageCount; k++) {
    const d = Math.max(1, Math.round((delaysMs[k] / 1000) * sampleRate));
    lengths[k] = d;
    cursors[k] = 0;
    buffers[k] = new Float32Array(d);
  }

  for (let i = 0; i < tailSamples; i++) {
    let x = noise();
    for (let k = 0; k < stageCount; k++) {
      const buf = buffers[k];
      const idx = cursors[k];
      const delayed = buf[idx];
      const g = gains[k];
      const v = x + g * delayed;
      buf[idx] = v;
      x = delayed - g * v;
      cursors[k] = idx + 1 >= lengths[k] ? 0 : idx + 1;
    }
    out[offset + i] = x;
  }
}

/**
 * Apply plate coloration and frequency-dependent decay in place to one
 * channel of the diffused tail.
 */
function shapePlateChannel(
  data: Float32Array,
  offset: number,
  tailSamples: number,
  sampleRate: number,
  decaySec: number,
  dampingHz: number
): void {
  const lowSplit = clamp(LOW_SPLIT_HZ, 40, sampleRate * 0.1);
  const highSplit = clamp(
    Math.min(HIGH_SPLIT_HZ, dampingHz * HIGH_SPLIT_DAMPING_RATIO),
    lowSplit * 2.5,
    sampleRate * 0.42
  );

  const inputHp = makeHighpass(INPUT_HIGHPASS_HZ, 0.70710678, sampleRate);
  const lowLp = makeLowpass(lowSplit, 0.70710678, sampleRate);
  const highHp = makeHighpass(highSplit, 0.70710678, sampleRate);

  const peak1 = makePeaking(MODAL_PEAKS[0].freq, MODAL_PEAKS[0].q, MODAL_PEAKS[0].gainDb, sampleRate);
  const peak2 = makePeaking(MODAL_PEAKS[1].freq, MODAL_PEAKS[1].q, MODAL_PEAKS[1].gainDb, sampleRate);
  const peak3 = makePeaking(MODAL_PEAKS[2].freq, MODAL_PEAKS[2].q, MODAL_PEAKS[2].gainDb, sampleRate);

  const brightA = 1 - Math.exp((-TWO_PI * dampingHz) / sampleRate);
  const darkCutoff = Math.max(400, dampingHz * DARK_DAMPING_RATIO);
  const darkA = 1 - Math.exp((-TWO_PI * darkCutoff) / sampleRate);

  const multLow = Math.exp(-LN_1000 / (decaySec * LOW_DECAY_RATIO * sampleRate));
  const multMid = Math.exp(-LN_1000 / (decaySec * sampleRate));
  const multHigh = Math.exp(-LN_1000 / (decaySec * HIGH_DECAY_RATIO * sampleRate));

  const bloomSamples = Math.max(1, Math.min(tailSamples, Math.floor(BLOOM_SEC * sampleRate)));
  const fadeSamples = Math.max(
    1,
    Math.min(Math.floor(0.03 * sampleRate), Math.floor(tailSamples * 0.1))
  );

  // Transposed direct-form II states.
  let hp1 = 0;
  let hp2 = 0;
  let p1s1 = 0;
  let p1s2 = 0;
  let p2s1 = 0;
  let p2s2 = 0;
  let p3s1 = 0;
  let p3s2 = 0;
  let low1 = 0;
  let low2 = 0;
  let high1 = 0;
  let high2 = 0;

  let hfLp = 0;
  let hfA = brightA;
  let envLow = 1;
  let envMid = 1;
  let envHigh = 1;

  for (let i = 0; i < tailSamples; i++) {
    const idx = offset + i;
    const raw = data[idx];

    // 1) Input high-pass: remove sub-140 Hz mud before the plate.
    let x = inputHp.b0 * raw + hp1;
    hp1 = inputHp.b1 * raw - inputHp.a1 * x + hp2;
    hp2 = inputHp.b2 * raw - inputHp.a2 * x;

    // 2) Subtle inharmonic modal colour (smooth steel-plate shimmer).
    let y = peak1.b0 * x + p1s1;
    p1s1 = peak1.b1 * x - peak1.a1 * y + p1s2;
    p1s2 = peak1.b2 * x - peak1.a2 * y;
    x = y;

    y = peak2.b0 * x + p2s1;
    p2s1 = peak2.b1 * x - peak2.a1 * y + p2s2;
    p2s2 = peak2.b2 * x - peak2.a2 * y;
    x = y;

    y = peak3.b0 * x + p3s1;
    p3s1 = peak3.b1 * x - peak3.a1 * y + p3s2;
    p3s2 = peak3.b2 * x - peak3.a2 * y;
    x = y;

    // 3) Complementary 3-band split: low / mid / high.
    const low = lowLp.b0 * x + low1;
    low1 = lowLp.b1 * x - lowLp.a1 * low + low2;
    low2 = lowLp.b2 * x - lowLp.a2 * low;

    const aboveLow = x - low;

    const high = highHp.b0 * aboveLow + high1;
    high1 = highHp.b1 * aboveLow - highHp.a1 * high + high2;
    high2 = highHp.b2 * aboveLow - highHp.a2 * high;

    const mid = aboveLow - high;

    // 4) Band decays + progressive high-frequency damping.
    envLow *= multLow;
    envMid *= multMid;
    envHigh *= multHigh;

    if ((i & 31) === 0) {
      const progress = i / tailSamples;
      hfA = brightA + (darkA - brightA) * progress * progress;
    }
    hfLp += hfA * (high - hfLp);

    let out = low * envLow + mid * envMid + hfLp * envHigh;

    // 5) Fast raised-cosine bloom and click-free end fade.
    if (i < bloomSamples) {
      const t = i / bloomSamples;
      out *= 0.5 - 0.5 * Math.cos(Math.PI * t);
    }
    const remaining = tailSamples - 1 - i;
    if (remaining < fadeSamples) {
      out *= remaining / fadeSamples;
    }

    data[idx] = out;
  }
}

/** Normalise a channel to constant energy with a gentle peak safety clamp. */
function normalizeChannel(data: Float32Array): void {
  const length = data.length;
  let energy = 0;
  let peak = 0;
  for (let i = 0; i < length; i++) {
    const v = data[i];
    const a = v < 0 ? -v : v;
    if (a > peak) peak = a;
    energy += v * v;
  }
  if (!Number.isFinite(energy) || energy <= 1e-12 || !Number.isFinite(peak) || peak <= 0) {
    data.fill(0);
    return;
  }
  let scale = Math.sqrt(TARGET_ENERGY_PER_CHANNEL / energy);
  if (!Number.isFinite(scale) || scale <= 0) {
    data.fill(0);
    return;
  }
  const scaledPeak = peak * scale;
  if (scaledPeak > PEAK_CEILING) {
    scale *= PEAK_CEILING / scaledPeak;
  }
  for (let i = 0; i < length; i++) {
    data[i] *= scale;
  }
}

/**
 * Create a stereo, large-plate impulse response.
 *
 * @param ctx        AudioContext used to allocate the buffer (defines sampleRate).
 * @param decaySec   Approximate mid-band RT60 decay time in seconds (clamped to 0.1 .. 8).
 * @param preDelayMs Silence before the plate blooms, in ms (default 28).
 * @param dampingHz  High-frequency damping cutoff at the start of the tail, in Hz (default 6200).
 */
export function createReverbImpulseResponse(
  ctx: AudioContext,
  decaySec: number,
  preDelayMs = DEFAULT_PRE_DELAY_MS,
  dampingHz = DEFAULT_DAMPING_HZ
): AudioBuffer {
  const sampleRate =
    Number.isFinite(ctx.sampleRate) && ctx.sampleRate > 0 ? ctx.sampleRate : 48000;
  const decay = clamp(
    Number.isFinite(decaySec) ? decaySec : DEFAULT_DECAY_SEC,
    MIN_DECAY_SEC,
    MAX_DECAY_SEC
  );
  const preDelay = clamp(
    Number.isFinite(preDelayMs) ? preDelayMs : DEFAULT_PRE_DELAY_MS,
    MIN_PRE_DELAY_MS,
    MAX_PRE_DELAY_MS
  );
  const damping = clamp(
    Number.isFinite(dampingHz) ? dampingHz : DEFAULT_DAMPING_HZ,
    400,
    Math.min(18000, sampleRate * 0.45)
  );

  const preDelaySamples = Math.round((preDelay / 1000) * sampleRate);
  const tailSamples = Math.max(1, Math.floor(decay * sampleRate));
  const totalSamples = preDelaySamples + tailSamples + 1;

  const buffer = ctx.createBuffer(2, totalSamples, sampleRate);
  const left = buffer.getChannelData(0);
  const right = buffer.getChannelData(1);

  // ---- 1) Independent deterministic dense diffusion per channel ----
  writeDiffusedTail(
    left,
    preDelaySamples,
    tailSamples,
    sampleRate,
    0x1a2b3c4d,
    DIFFUSER_DELAYS_MS[0],
    DIFFUSER_GAINS
  );
  writeDiffusedTail(
    right,
    preDelaySamples,
    tailSamples,
    sampleRate,
    0x6f5e4d3c,
    DIFFUSER_DELAYS_MS[1],
    DIFFUSER_GAINS
  );

  // ---- 2) Complementary stereo cross-bleed (plate coupling, mono-safe) ----
  for (let i = 0; i < tailSamples; i++) {
    const idx = preDelaySamples + i;
    const l = left[idx];
    const r = right[idx];
    left[idx] = SELF_GAIN * l + CROSS_BLEED * r;
    right[idx] = SELF_GAIN * r + CROSS_BLEED * l;
  }

  // ---- 3) Plate tone shaping + frequency-dependent multi-band decay ----
  shapePlateChannel(left, preDelaySamples, tailSamples, sampleRate, decay, damping);
  shapePlateChannel(right, preDelaySamples, tailSamples, sampleRate, decay, damping);

  // ---- 4) Constant-energy normalisation + gentle peak safety clamp ----
  normalizeChannel(left);
  normalizeChannel(right);

  return buffer;
}
