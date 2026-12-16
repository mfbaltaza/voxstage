/**
 * Procedural reverb impulse responses.
 *
 * Generates a lush stereo impulse response from decorrelated, progressively
 * damped noise with a short pre-delay, a few early reflections and an
 * exponential -60 dB decay envelope. No assets, no network, no allocation
 * beyond the returned AudioBuffer.
 */

const TWO_PI = Math.PI * 2;

/** Natural log of 1000: an exponential envelope with this rate falls 60 dB in 1 second. */
const LN_1000 = 6.907755278982137;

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

/**
 * Create a stereo, exponentially-decaying filtered-noise impulse response.
 *
 * @param ctx        AudioContext used to allocate the buffer (defines sampleRate).
 * @param decaySec   Approximate RT60 decay time in seconds (clamped to 0.1 .. 8).
 * @param preDelayMs Silence before the reverb tail starts, in ms (default 20).
 * @param dampingHz  High-frequency damping cutoff at the start of the tail, in Hz (default 5500).
 */
export function createReverbImpulseResponse(
  ctx: AudioContext,
  decaySec: number,
  preDelayMs = 20,
  dampingHz = 5500
): AudioBuffer {
  const sampleRate = ctx.sampleRate > 0 && Number.isFinite(ctx.sampleRate) ? ctx.sampleRate : 48000;
  const decay = clamp(Number.isFinite(decaySec) ? decaySec : 1.2, 0.1, 8);
  const preDelay = clamp(Number.isFinite(preDelayMs) ? preDelayMs : 20, 0, 200);
  const damping = clamp(Number.isFinite(dampingHz) ? dampingHz : 5500, 400, Math.min(18000, sampleRate * 0.45));

  const preDelaySamples = Math.round((preDelay / 1000) * sampleRate);
  const tailSamples = Math.max(1, Math.floor(decay * sampleRate));
  const totalSamples = preDelaySamples + tailSamples + 1;

  const buffer = ctx.createBuffer(2, totalSamples, sampleRate);

  // -60 dB at the end of the tail
  const decayRate = LN_1000 / decay;

  // One-pole low-pass: y[n] = (1 - a) * x[n] + a * y[n - 1], where a = exp(-2*pi*fc/sr).
  // The cutoff glides from `damping` at the start down to ~32 % of it by the end,
  // so the tail naturally darkens as it decays.
  const brightCoeff = Math.exp((-TWO_PI * damping) / sampleRate);
  const darkCoeff = Math.exp((-TWO_PI * damping * 0.32) / sampleRate);

  // Early reflection taps (seconds) — slightly different per channel for stereo width.
  const earlyTimes = [0.0107, 0.0179, 0.0263, 0.0367, 0.0479, 0.0613, 0.0787, 0.0941];

  const attackSamples = Math.max(1, Math.floor(0.004 * sampleRate));
  const fadeSamples = Math.max(1, Math.floor(Math.min(0.03 * sampleRate, tailSamples * 0.1)));

  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    const noise = createNoiseSource((0x9e3779b9 ^ (ch === 0 ? 0x1a2b3c4d : 0x6f5e4d3c)) >>> 0);

    // ---- Diffuse, damped noise tail ----
    let lp = 0;
    let lpCoeff = brightCoeff;

    for (let i = 0; i < tailSamples; i++) {
      if ((i & 63) === 0) {
        const progress = i / tailSamples;
        lpCoeff = brightCoeff + (darkCoeff - brightCoeff) * progress * progress;
      }

      const tSec = i / sampleRate;
      const env = Math.exp(-decayRate * tSec);
      const attack = i < attackSamples ? i / attackSamples : 1;
      const remaining = tailSamples - i;
      const fade = remaining < fadeSamples ? remaining / fadeSamples : 1;

      const white = noise();
      lp = (1 - lpCoeff) * white + lpCoeff * lp;

      data[preDelaySamples + i] += lp * env * attack * fade;
    }

    // ---- Early reflections (discrete, slightly alternating polarity) ----
    for (let k = 0; k < earlyTimes.length; k++) {
      // Deterministic per-channel offset so L/R reflections are not identical.
      const spread = ch === 0 ? 1 : 1.093;
      const micro = (((k * 17 + ch * 5) % 7) - 3) * 0.00035;
      const offsetSec = earlyTimes[k] * spread + micro;
      const idx = preDelaySamples + Math.floor(offsetSec * sampleRate);
      if (idx < 0 || idx >= totalSamples) continue;
      const sign = (k + ch) % 2 === 0 ? 1 : -1;
      const level = ((k + ch) % 2 === 0 ? 0.62 : 0.42) * Math.pow(0.74, k);
      data[idx] += sign * level;
    }

    // ---- Normalise to a predictable peak level ----
    let peak = 0;
    for (let i = 0; i < totalSamples; i++) {
      const a = Math.abs(data[i]);
      if (a > peak) peak = a;
    }
    if (peak > 1e-9) {
      const scale = 0.9 / peak;
      for (let i = 0; i < totalSamples; i++) data[i] *= scale;
    }
  }

  return buffer;
}
