import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as vm from 'node:vm';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const WORKLET_CODE = readFileSync(
  resolve(__dirname, '../../public/worklets/autotune-processor.js'),
  'utf8',
);

const SR = 48000;
const QUANTUM = 128;

interface WorkletConfig {
  autotuneEnabled: boolean;
  keyRoot: number;
  scaleIntervals: number[];
  retuneSpeedMs: number;
  correctionStrength: number;
  humanize: number;
  lowLatencyWindow: boolean;
  gateOpenDb: number;
  gateCloseDb: number;
}

interface Telemetry {
  type: string;
  timestamp: number;
  detectedHz: number;
  targetHz: number;
  detectedMidi: number;
  targetMidi: number;
  centsError: number;
  clarity: number;
  rms: number;
  voiced: boolean;
  gateOpen: boolean;
  pitchRatio: number;
}

interface Harness {
  processor: {
    process: (inputs: Float32Array[][], outputs: Float32Array[][]) => boolean;
    port: {
      onmessage: ((event: { data: unknown }) => void) | null;
      postMessage: (message: unknown) => void;
    };
  };
  telemetry: Telemetry[];
  sandbox: { currentTime: number; sampleRate: number };
  sampleRate: number;
}

const DEFAULT_CONFIG: WorkletConfig = {
  autotuneEnabled: true,
  keyRoot: 0,
  scaleIntervals: [0, 2, 4, 5, 7, 9, 11],
  retuneSpeedMs: 0,
  correctionStrength: 1,
  humanize: 0,
  lowLatencyWindow: false,
  gateOpenDb: -44,
  gateCloseDb: -54,
};

function createHarness(config: Partial<WorkletConfig> = {}, sampleRate = SR): Harness {
  const telemetry: Telemetry[] = [];
  let registeredCtor: (new (options: unknown) => Harness['processor']) | null = null;

  class MockAudioWorkletProcessor {
    port: Harness['processor']['port'];

    constructor() {
      this.port = {
        onmessage: null,
        postMessage: (message: unknown) => {
          const msg = message as Telemetry;
          if (msg && msg.type === 'telemetry') telemetry.push(msg);
        },
      };
    }
  }

  const sandbox: Record<string, unknown> = {
    sampleRate,
    currentTime: 0,
    AudioWorkletProcessor: MockAudioWorkletProcessor,
    registerProcessor: (name: string, ctor: typeof registeredCtor) => {
      if (name !== 'autotune-processor') {
        throw new Error(`Unexpected processor name: ${name}`);
      }
      registeredCtor = ctor;
    },
  };

  const context = vm.createContext(sandbox);
  new vm.Script(WORKLET_CODE, { filename: 'autotune-processor.js' }).runInContext(context);

  if (registeredCtor === null) throw new Error('autotune-processor did not register');
  const ProcessorCtor = registeredCtor as unknown as new (options: unknown) => Harness['processor'];

  const initialConfig: WorkletConfig = { ...DEFAULT_CONFIG, ...config };
  const processor = new ProcessorCtor({ processorOptions: { config: initialConfig } });

  return {
    processor,
    telemetry,
    sandbox: sandbox as unknown as Harness['sandbox'],
    sampleRate,
  };
}

function processSignal(harness: Harness, input: Float32Array, channels = 1): Float32Array {
  const out = new Float32Array(input.length);
  const inChunk = new Float32Array(QUANTUM);
  const outChunks: Float32Array[] = [];
  for (let c = 0; c < channels; c++) outChunks.push(new Float32Array(QUANTUM));
  const inputs = [[inChunk]];
  const outputs = [outChunks];

  for (let offset = 0; offset < input.length; offset += QUANTUM) {
    const len = Math.min(QUANTUM, input.length - offset);
    inChunk.fill(0);
    inChunk.set(input.subarray(offset, offset + len));
    for (const chunk of outChunks) chunk.fill(0);
    harness.sandbox.currentTime = offset / harness.sampleRate;
    harness.processor.process(inputs, outputs);
    out.set(outChunks[0].subarray(0, len), offset);
  }
  return out;
}

function sendConfig(harness: Harness, params: Partial<WorkletConfig>): void {
  harness.processor.port.onmessage?.({
    data: { type: 'config', params: { ...DEFAULT_CONFIG, ...params } },
  });
}

function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

function hzToCents(hz: number, referenceHz: number): number {
  return 1200 * Math.log2(hz / referenceHz);
}

function midiOfHz(hz: number): number {
  return 69 + 12 * Math.log2(hz / 440);
}

interface ToneOptions {
  freq: number;
  seconds: number;
  sampleRate?: number;
  amp?: number;
  harmonics?: number[];
  detuneCents?: number;
  vibratoCents?: number;
  vibratoHz?: number;
  dcOffset?: number;
}

function makeHarmonicTone(options: ToneOptions): Float32Array {
  const sr = options.sampleRate ?? SR;
  const seconds = options.seconds;
  const n = Math.floor(seconds * sr);
  const out = new Float32Array(n);
  const amp = options.amp ?? 0.32;
  const harmonics = options.harmonics ?? [1, 0.55, 0.32, 0.2, 0.12, 0.07];
  const dcOffset = options.dcOffset ?? 0;
  let harmonicSum = 0;
  for (const h of harmonics) harmonicSum += Math.abs(h);
  const scale = amp / harmonicSum;
  const detuneRatio = Math.pow(2, (options.detuneCents ?? 0) / 1200);
  const vibratoCents = options.vibratoCents ?? 0;
  const vibratoHz = options.vibratoHz ?? 5.5;
  let phase = 0;

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let freqRatio = detuneRatio;
    if (vibratoCents !== 0) {
      freqRatio *= Math.pow(2, (vibratoCents * Math.sin(2 * Math.PI * vibratoHz * t)) / 1200);
    }
    const f = options.freq * freqRatio;
    phase += (2 * Math.PI * f) / sr;

    let sample = 0;
    for (let k = 0; k < harmonics.length; k++) {
      sample += harmonics[k] * Math.sin((k + 1) * phase + k * 0.37);
    }
    // Gentle fade-in/out to avoid test clicks at signal edges.
    let envelope = 1;
    const fadeSamples = Math.min(Math.floor(0.005 * sr), Math.floor(n / 4));
    if (i < fadeSamples) envelope = i / fadeSamples;
    else if (i >= n - fadeSamples) envelope = (n - 1 - i) / fadeSamples;
    out[i] = sample * scale * envelope + dcOffset;
  }
  return out;
}

function makeNoiseBurst(seconds: number, amp = 0.25, sampleRate = SR, dcOffset = 0): Float32Array {
  const n = Math.floor(seconds * sampleRate);
  const out = new Float32Array(n);
  let state = 0x12345678;
  for (let i = 0; i < n; i++) {
    // Deterministic LCG pseudo-random noise.
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const white = (state / 0xffffffff) * 2 - 1;
    // Crude high-pass emphasis to emulate a sibilant ("s") burst.
    out[i] = white * amp + dcOffset;
  }
  return out;
}

/**
 * Deterministic band-limited noise (RBJ constant-peak bandpass over white
 * noise), normalized to a target RMS. Used to synthesize realistic "s"/"sh"
 * sibilants and "t/k" plosive transients.
 */
function makeBandNoise(
  seconds: number,
  lowHz: number,
  highHz: number,
  targetRms: number,
  sampleRate = SR,
  seed = 0x12345678,
  fadeMs = 0,
): Float32Array {
  const n = Math.floor(seconds * sampleRate);
  const white = new Float32Array(n);
  let state = seed >>> 0;
  for (let i = 0; i < n; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    white[i] = (state / 0xffffffff) * 2 - 1;
  }
  const center = Math.sqrt(lowHz * highHz);
  const q = center / Math.max(1, highHz - lowHz);
  const w0 = (2 * Math.PI * center) / sampleRate;
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  const b0 = alpha / a0;
  const b2 = -alpha / a0;
  const a1 = (-2 * Math.cos(w0)) / a0;
  const a2 = (1 - alpha) / a0;
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  const filtered = new Float32Array(n);
  let energy = 0;
  for (let i = 0; i < n; i++) {
    const x = white[i];
    const y = b0 * x + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    filtered[i] = y;
    energy += y * y;
  }
  const rawRms = Math.sqrt(energy / Math.max(1, n));
  const scale = rawRms > 1e-12 ? targetRms / rawRms : 0;
  const fade = Math.max(
    0,
    Math.min(Math.floor((fadeMs / 1000) * sampleRate), Math.floor(n / 2)),
  );
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let env = 1;
    if (fade > 0) {
      if (i < fade) env = i / fade;
      else if (i >= n - fade) env = (n - 1 - i) / fade;
    }
    out[i] = filtered[i] * scale * env;
  }
  return out;
}

/** Harmonic vocal tone plus additive band-limited breath noise at a target SNR. */
function makeBreathyVocal(
  options: ToneOptions & {
    snrDb: number;
    noiseLowHz?: number;
    noiseHighHz?: number;
    seed?: number;
  },
): Float32Array {
  const sr = options.sampleRate ?? SR;
  const tone = makeHarmonicTone(options);
  const midStart = Math.floor(tone.length * 0.2);
  const midEnd = Math.floor(tone.length * 0.8);
  const toneRms = rmsOf(tone, midStart, midEnd);
  const noiseRms = toneRms / Math.pow(10, options.snrDb / 20);
  const noise = makeBandNoise(
    options.seconds,
    options.noiseLowHz ?? 500,
    options.noiseHighHz ?? 7000,
    noiseRms,
    sr,
    options.seed ?? 0x2468ace1,
  );
  const out = new Float32Array(tone.length);
  for (let i = 0; i < tone.length; i++) out[i] = tone[i] + noise[i];
  return out;
}

/** Short 12 ms plosive ("t/k") transient: fast attack, quick decay. */
function makePlosiveBurst(
  seconds = 0.012,
  targetRms = 0.2,
  sampleRate = SR,
  seed = 0x55aa33cc,
): Float32Array {
  const burst = makeBandNoise(seconds, 2200, 7000, 1, sampleRate, seed);
  const n = burst.length;
  let energy = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    const attack = Math.min(1, i / (0.0005 * sampleRate));
    const decay = Math.exp(-t / (seconds * 0.45));
    const tailFade = Math.min(1, (n - 1 - i) / (0.001 * sampleRate));
    const env = attack * decay * tailFade;
    burst[i] *= env;
    energy += burst[i] * burst[i];
  }
  const rms = Math.sqrt(energy / Math.max(1, n));
  const scale = rms > 1e-12 ? targetRms / rms : 0;
  for (let i = 0; i < n; i++) burst[i] *= scale;
  return burst;
}

function concatSignals(...parts: Float32Array[]): Float32Array {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Float32Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

interface PitchEstimate {
  hz: number;
  clarity: number;
}

/** Autocorrelation / NSDF pitch estimator for inspecting synthesized audio output. */
function estimatePitch(
  signal: Float32Array,
  sampleRate = SR,
  options: { minHz?: number; maxHz?: number; windowSize?: number } = {},
): PitchEstimate {
  const minHz = options.minHz ?? 70;
  const maxHz = options.maxHz ?? 1400;
  const windowSize = Math.min(signal.length, options.windowSize ?? 4096);
  if (windowSize < 64) return { hz: 0, clarity: 0 };

  const start = Math.floor((signal.length - windowSize) / 2);
  let mean = 0;
  for (let i = 0; i < windowSize; i++) mean += signal[start + i];
  mean /= windowSize;

  const buf = new Float64Array(windowSize);
  let total = 0;
  const prefix = new Float64Array(windowSize + 1);
  for (let i = 0; i < windowSize; i++) {
    const v = signal[start + i] - mean;
    buf[i] = v;
    total += v * v;
    prefix[i + 1] = total;
  }
  if (total < 1e-9) return { hz: 0, clarity: 0 };

  const minLag = Math.max(2, Math.floor(sampleRate / maxHz));
  const maxLag = Math.min(Math.floor(sampleRate / minHz), windowSize - 3);
  const nsdf = new Float64Array(maxLag + 2);

  for (let tau = 1; tau <= maxLag + 1; tau++) {
    const len = windowSize - tau;
    let ac = 0;
    for (let j = 0; j < len; j++) ac += buf[j] * buf[j + tau];
    const m = prefix[len] + (total - prefix[tau]);
    nsdf[tau] = m > 1e-12 ? (2 * ac) / m : 0;
  }

  let leftInitial = false;
  let runLag = -1;
  let runVal = -1;
  let highest = -1;
  const peaks: { lag: number; val: number }[] = [];
  for (let tau = 1; tau <= maxLag; tau++) {
    const v = nsdf[tau];
    const prev = nsdf[tau - 1];
    if (v > 0) {
      if (!leftInitial) continue;
      if (prev <= 0) {
        runLag = tau;
        runVal = v;
      } else if (v > runVal) {
        runLag = tau;
        runVal = v;
      }
    } else {
      leftInitial = true;
      if (runLag >= minLag && runVal > 0) {
        peaks.push({ lag: runLag, val: runVal });
        if (runVal > highest) highest = runVal;
      }
      runLag = -1;
      runVal = -1;
    }
  }
  if (runLag >= minLag && runVal > 0) {
    peaks.push({ lag: runLag, val: runVal });
    if (runVal > highest) highest = runVal;
  }
  if (peaks.length === 0 || highest < 0.2) return { hz: 0, clarity: Math.max(0, highest) };

  const cutoff = highest * 0.9;
  let chosen = peaks[peaks.length - 1];
  for (const peak of peaks) {
    if (peak.val >= cutoff) {
      chosen = peak;
      break;
    }
  }

  let shift = 0;
  const p = chosen.lag;
  if (p - 1 >= 1 && p + 1 <= maxLag + 1) {
    const y0 = nsdf[p - 1];
    const y1 = nsdf[p];
    const y2 = nsdf[p + 1];
    const denom = y0 - 2 * y1 + y2;
    if (Math.abs(denom) > 1e-9) {
      shift = clamp((0.5 * (y0 - y2)) / denom, -0.5, 0.5);
    }
  }
  const period = p + shift;
  return { hz: period > 0 ? sampleRate / period : 0, clarity: chosen.val };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function rmsOf(signal: Float32Array, start = 0, end = signal.length): number {
  let sum = 0;
  const from = Math.max(0, start);
  const to = Math.min(signal.length, end);
  for (let i = from; i < to; i++) sum += signal[i] * signal[i];
  return Math.sqrt(sum / Math.max(1, to - from));
}

function maxAbs(signal: Float32Array): number {
  let max = 0;
  for (let i = 0; i < signal.length; i++) {
    const v = Math.abs(signal[i]);
    if (v > max) max = v;
  }
  return max;
}

function hasNonFinite(signal: Float32Array): boolean {
  for (let i = 0; i < signal.length; i++) {
    if (!Number.isFinite(signal[i])) return true;
  }
  return false;
}

function maxSampleStep(signal: Float32Array): number {
  let max = 0;
  for (let i = 1; i < signal.length; i++) {
    const d = Math.abs(signal[i] - signal[i - 1]);
    if (d > max) max = d;
  }
  return max;
}

function correlation(a: Float32Array, b: Float32Array, start = 0, end = a.length): number {
  const from = Math.max(0, start);
  const to = Math.min(a.length, b.length, end);
  let dot = 0;
  let ea = 0;
  let eb = 0;
  for (let i = from; i < to; i++) {
    dot += a[i] * b[i];
    ea += a[i] * a[i];
    eb += b[i] * b[i];
  }
  const denom = Math.sqrt(ea * eb);
  return denom > 1e-12 ? dot / denom : 0;
}

/** Zero-mean (DC-insensitive) correlation for signals carrying a DC offset. */
function acCorrelation(a: Float32Array, b: Float32Array, start: number, end: number): number {
  const from = Math.max(0, start);
  const to = Math.min(a.length, b.length, end);
  const n = Math.max(1, to - from);
  let ma = 0;
  let mb = 0;
  for (let i = from; i < to; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= n;
  mb /= n;
  let dot = 0;
  let ea = 0;
  let eb = 0;
  for (let i = from; i < to; i++) {
    const x = a[i] - ma;
    const y = b[i] - mb;
    dot += x * y;
    ea += x * x;
    eb += y * y;
  }
  const denom = Math.sqrt(ea * eb);
  return denom > 1e-12 ? dot / denom : 0;
}

/**
 * Hann-windowed harmonic analysis: fraction of energy that sits on integer
 * harmonics of f0 (harmonic clarity / SNR) and residual THD.
 */
function harmonicMetrics(
  signal: Float32Array,
  sampleRate: number,
  f0: number,
  start: number,
  end: number,
  harmonics = 8,
): { harmonicRatio: number; thdPercent: number } {
  const from = Math.max(0, start);
  const to = Math.min(signal.length, end);
  const n = to - from;
  const window = new Float64Array(n);
  let winSum = 0;
  let windowedEnergy = 0;
  for (let i = 0; i < n; i++) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
    window[i] = w;
    winSum += w;
    const v = signal[from + i] * w;
    windowedEnergy += v * v;
  }
  // A Hann window has mean square 3/8, so unwindowed signal energy is ~E/0.375.
  const totalPower = windowedEnergy / (0.375 * n);
  let harmonicPower = 0;
  for (let k = 1; k <= harmonics; k++) {
    const omega = (2 * Math.PI * k * f0) / sampleRate;
    let re = 0;
    let im = 0;
    for (let i = 0; i < n; i++) {
      const v = signal[from + i] * window[i];
      re += v * Math.cos(omega * i);
      im += v * Math.sin(omega * i);
    }
    const amp = (2 * Math.sqrt(re * re + im * im)) / winSum;
    harmonicPower += 0.5 * amp * amp;
  }
  const ratio = totalPower > 1e-12 ? harmonicPower / totalPower : 0;
  const thd = Math.sqrt(Math.max(0, 1 - ratio));
  return { harmonicRatio: ratio, thdPercent: thd * 100 };
}

function voicedTelemetry(harness: Harness, afterSeconds = 0): Telemetry[] {
  return harness.telemetry.filter((msg) => msg.voiced && msg.timestamp >= afterSeconds);
}

function smoothstep01(x: number): number {
  const c = clamp(x, 0, 1);
  return c * c * (3 - 2 * c);
}

/** Phase-continuous harmonic vocal with arbitrary time-varying detune / envelope / noise. */
function makeContourTone(options: {
  freq: number;
  seconds: number;
  sampleRate?: number;
  amp?: number;
  harmonics?: number[];
  centsAt: (t: number) => number;
  ampAt?: (t: number) => number;
  noise?: {
    lowHz: number;
    highHz: number;
    rmsAt: (t: number) => number;
    seed?: number;
  };
}): Float32Array {
  const sr = options.sampleRate ?? SR;
  const n = Math.floor(options.seconds * sr);
  const out = new Float32Array(n);
  const harmonics = options.harmonics ?? [1, 0.55, 0.32, 0.2, 0.12, 0.07];
  let harmonicSum = 0;
  for (const h of harmonics) harmonicSum += Math.abs(h);
  const scale = (options.amp ?? 0.32) / harmonicSum;
  const noise = options.noise
    ? makeBandNoise(
        options.seconds,
        options.noise.lowHz,
        options.noise.highHz,
        1,
        sr,
        options.noise.seed ?? 0xabcdef01,
      )
    : null;
  const fadeSamples = Math.max(1, Math.floor(0.005 * sr));
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const cents = options.centsAt(t);
    const f = options.freq * Math.pow(2, cents / 1200);
    phase += (2 * Math.PI * f) / sr;
    let sample = 0;
    for (let k = 0; k < harmonics.length; k++) {
      sample += harmonics[k] * Math.sin((k + 1) * phase + k * 0.37);
    }
    const edge = Math.min(1, i / fadeSamples, (n - 1 - i) / fadeSamples);
    const ampEnv = options.ampAt ? options.ampAt(t) : 1;
    sample *= scale * edge * ampEnv;
    if (noise && options.noise) {
      sample += noise[i] * options.noise.rmsAt(t);
    }
    out[i] = sample;
  }
  return out;
}

/** Process one quantum at a time, invoking an observer after each render quantum. */
function processSignalObserved(
  harness: Harness,
  input: Float32Array,
  observe: (offset: number, processor: Harness['processor']) => void,
): Float32Array {
  const out = new Float32Array(input.length);
  const inChunk = new Float32Array(QUANTUM);
  const outChunk = new Float32Array(QUANTUM);
  for (let offset = 0; offset < input.length; offset += QUANTUM) {
    const len = Math.min(QUANTUM, input.length - offset);
    inChunk.fill(0);
    inChunk.set(input.subarray(offset, offset + len));
    outChunk.fill(0);
    harness.sandbox.currentTime = offset / harness.sampleRate;
    harness.processor.process([[inChunk]], [[outChunk]]);
    out.set(outChunk.subarray(0, len), offset);
    observe(offset, harness.processor);
  }
  return out;
}

describe('autotune-processor', () => {
  it(
    'detects pitch within 2 cents across 82-1175 Hz at 44.1, 48 and 96 kHz',
    () => {
      const cases = [
        { hz: 82.41, cents: 25 },
        { hz: 98, cents: -30 },
        { hz: 110, cents: 35 },
        { hz: 220, cents: -40 },
        { hz: 440, cents: 30 },
        { hz: 659.25, cents: -25 },
        { hz: 880, cents: 35 },
        { hz: 1174.66, cents: -30 },
      ];
      let worstCents = 0;
      for (const sampleRate of [44100, 48000, 96000]) {
        for (const c of cases) {
          const harness = createHarness({ autotuneEnabled: false }, sampleRate);
          const input = makeHarmonicTone({
            freq: c.hz,
            seconds: 0.42,
            detuneCents: c.cents,
            sampleRate,
          });
          processSignal(harness, input);
          const voiced = voicedTelemetry(harness, 0.18);
          expect(voiced.length, `no voiced telemetry for ${c.hz} Hz @ ${sampleRate}`).toBeGreaterThan(2);
          const last = voiced[voiced.length - 1];
          const expectedHz = c.hz * Math.pow(2, c.cents / 1200);
          const errCents = Math.abs(hzToCents(last.detectedHz, expectedHz));
          worstCents = Math.max(worstCents, errCents);
          expect(errCents, `pitch error for ${c.hz} Hz @ ${sampleRate}`).toBeLessThan(2);
          expect(last.clarity).toBeGreaterThan(0.55);
        }
      }
      expect(worstCents).toBeLessThan(2);
    },
    60000,
  );

  it(
    'stays octave/twelfth immune on formant-shaped strong 2nd/3rd harmonic vocals',
    () => {
      const cases = [
        { hz: 95, harmonics: [1, 2, 0.25, 0.1], cents: 20, label: '95 Hz, 2nd harmonic 2x louder' },
        { hz: 110, harmonics: [1, 1.8, 1.4, 0.2], cents: -25, label: '110 Hz strong h2+h3' },
        { hz: 110, harmonics: [1, 0.35, 1.8, 0.2], cents: 15, label: '110 Hz dominant h3' },
        { hz: 98, harmonics: [1, 1.8, 1.2, 0.3], cents: 30, label: '98 Hz strong h2/h3' },
        { hz: 130, harmonics: [1, 2.0, 0.3], cents: -20, label: '130 Hz strong h2' },
        { hz: 82.41, harmonics: [1, 1.6, 0.8, 0.2], cents: 10, label: '82 Hz strong h2/h3' },
      ];
      for (const c of cases) {
        const harness = createHarness({ autotuneEnabled: false }, SR);
        const input = makeHarmonicTone({
          freq: c.hz,
          seconds: 0.48,
          harmonics: c.harmonics,
          detuneCents: c.cents,
          sampleRate: SR,
        });
        processSignal(harness, input);
        const voiced = voicedTelemetry(harness, 0.22);
        expect(voiced.length, `${c.label}: no voiced telemetry`).toBeGreaterThan(1);
        const last = voiced[voiced.length - 1];
        const expectedHz = c.hz * Math.pow(2, c.cents / 1200);
        const errCents = Math.abs(hzToCents(last.detectedHz, expectedHz));
        expect(errCents, `${c.label}: detected ${last.detectedHz.toFixed(2)} Hz`).toBeLessThan(5);
        expect(Math.abs(last.detectedMidi - midiOfHz(expectedHz)), c.label).toBeLessThan(0.3);
        expect(last.clarity).toBeGreaterThan(0.6);
      }
    },
    45000,
  );

  it(
    'shifts pitch to <2 cents across registers with clean harmonics and steady level',
    () => {
      const cases = [
        { hz: 82.41, cents: 40, targetMidi: 40 },
        { hz: 110, cents: 45, targetMidi: 45 },
        { hz: 220, cents: -60, targetMidi: 57 },
        { hz: 330, cents: 55, targetMidi: 65 },
        { hz: 440, cents: -45, targetMidi: 69 },
        { hz: 659.25, cents: 35, targetMidi: 76 },
        { hz: 880, cents: -45, targetMidi: 81 },
        { hz: 1174.66, cents: 30, targetMidi: 86 },
      ];
      for (const c of cases) {
        const harness = createHarness(
          {
            retuneSpeedMs: 0,
            correctionStrength: 1,
            humanize: 0,
            autotuneEnabled: true,
            lowLatencyWindow: false,
          },
          SR,
        );
        const seconds = 0.82;
        const input = makeHarmonicTone({
          freq: c.hz,
          seconds,
          detuneCents: c.cents,
          sampleRate: SR,
        });
        const output = processSignal(harness, input);
        expect(hasNonFinite(output)).toBe(false);
        expect(maxAbs(output)).toBeLessThan(1.5);

        const targetHz = midiToHz(c.targetMidi);
        const start = Math.floor(0.48 * SR);
        const end = Math.floor(0.76 * SR);
        const region = output.subarray(start, end);
        const estimate = estimatePitch(region, SR, {
          minHz: targetHz * 0.6,
          maxHz: targetHz * 1.6,
          windowSize: 4096,
        });
        expect(estimate.clarity, `output clarity ${c.hz}`).toBeGreaterThan(0.9);
        const errCents = Math.abs(hzToCents(estimate.hz, targetHz));
        expect(errCents, `output pitch error for ${c.hz}`).toBeLessThan(2);

        // Energy preservation and no amplitude pumping in 20 ms RMS windows.
        const inRms = rmsOf(input, start, end);
        const outRms = rmsOf(output, start, end);
        expect(outRms).toBeGreaterThan(inRms * 0.78);
        expect(outRms).toBeLessThan(inRms * 1.25);
        const win = Math.floor(0.02 * SR);
        let minWin = Infinity;
        let maxWin = 0;
        for (let p = start; p + win <= end; p += win) {
          const r = rmsOf(output, p, p + win);
          if (r < minWin) minWin = r;
          if (r > maxWin) maxWin = r;
        }
        expect(maxWin / Math.max(1e-9, minWin), `amplitude pumping ${c.hz}`).toBeLessThan(1.25);

        // Harmonic clarity / low THD on the realized output pitch (pitch error
        // relative to the target is asserted separately above).
        const metrics = harmonicMetrics(output, SR, estimate.hz, start, end, 8);
        expect(metrics.harmonicRatio, `harmonic ratio ${c.hz}`).toBeGreaterThan(0.99);
        expect(metrics.thdPercent, `THD ${c.hz}`).toBeLessThan(3);

        const voiced = voicedTelemetry(harness, 0.25);
        expect(voiced.length).toBeGreaterThan(0);
        expect(voiced[voiced.length - 1].targetMidi).toBe(c.targetMidi);
      }
    },
    90000,
  );

  it(
    'produces click-free transitions, fast glides, octave jumps and window swaps',
    () => {
      const sr = SR;
      const clickLimit = (input: Float32Array): number =>
        Math.max(maxSampleStep(input) * 1.6 + 0.012, 0.02);

      // 1) Multi-note transitions with detune and independent note envelopes.
      {
        const parts: Float32Array[] = [];
        for (const f of [220, 277.18, 329.63, 440, 220]) {
          parts.push(makeHarmonicTone({ freq: f, seconds: 0.22, detuneCents: 35, amp: 0.3 }));
        }
        const input = concatSignals(...parts);
        const harness = createHarness({ retuneSpeedMs: 0, correctionStrength: 1, humanize: 0 });
        const output = processSignal(harness, input);
        expect(hasNonFinite(output)).toBe(false);
        expect(maxSampleStep(output)).toBeLessThan(clickLimit(input));
      }

      // 2) Fast continuous pitch glide 220 Hz -> 440 Hz (triggers window swaps).
      {
        const seconds = 1.1;
        const n = Math.floor(seconds * sr);
        const input = new Float32Array(n);
        let phase = 0;
        for (let i = 0; i < n; i++) {
          const t = i / sr;
          const f =
            t < 0.22
              ? 220
              : t < 0.72
                ? 220 * Math.pow(2, Math.min(1, (t - 0.22) / 0.5))
                : 440;
          phase += (2 * Math.PI * f) / sr;
          const fade = Math.min(1, i / (0.01 * sr), (n - 1 - i) / (0.01 * sr));
          input[i] =
            (Math.sin(phase) + 0.5 * Math.sin(2 * phase) + 0.3 * Math.sin(3 * phase)) *
            0.15 *
            fade;
        }
        const harness = createHarness({ retuneSpeedMs: 0, correctionStrength: 1, humanize: 0 });
        const output = processSignal(harness, input);
        expect(hasNonFinite(output)).toBe(false);
        expect(maxSampleStep(output)).toBeLessThan(clickLimit(input));
      }

      // 3) Octave jump 220 Hz -> 440 Hz.
      {
        const seconds = 1.1;
        const n = Math.floor(seconds * sr);
        const input = new Float32Array(n);
        let phase = 0;
        for (let i = 0; i < n; i++) {
          const t = i / sr;
          const f = t < 0.55 ? 220 : 440;
          phase += (2 * Math.PI * f) / sr;
          const fade = Math.min(1, i / (0.01 * sr), (n - 1 - i) / (0.01 * sr));
          input[i] =
            (Math.sin(phase) + 0.5 * Math.sin(2 * phase) + 0.3 * Math.sin(3 * phase)) *
            0.15 *
            fade;
        }
        const harness = createHarness({ retuneSpeedMs: 0, correctionStrength: 1, humanize: 0 });
        const output = processSignal(harness, input);
        expect(hasNonFinite(output)).toBe(false);
        expect(maxSampleStep(output)).toBeLessThan(clickLimit(input));
      }

      // 4) Vibrato note (repeated shifter window retunes).
      {
        const input = makeHarmonicTone({
          freq: 330,
          seconds: 0.9,
          detuneCents: 30,
          vibratoCents: 60,
          vibratoHz: 6.0,
          sampleRate: sr,
        });
        const harness = createHarness({ retuneSpeedMs: 0, correctionStrength: 1, humanize: 0 });
        const output = processSignal(harness, input);
        expect(hasNonFinite(output)).toBe(false);
        expect(maxSampleStep(output)).toBeLessThan(clickLimit(input));
      }
    },
    60000,
  );

  it(
    'hard tune snaps tightly while humanize centers pitch and preserves 4-8 Hz vibrato',
    () => {
      const inputOptions = {
        freq: 220,
        seconds: 1.25,
        detuneCents: -35,
        vibratoCents: 55,
        vibratoHz: 5.8,
        sampleRate: SR,
      };

      const hardHarness = createHarness({
        retuneSpeedMs: 0,
        correctionStrength: 1,
        humanize: 0,
        autotuneEnabled: true,
      });
      const hardOutput = processSignal(hardHarness, makeHarmonicTone(inputOptions));
      expect(hasNonFinite(hardOutput)).toBe(false);

      const naturalHarness = createHarness({
        retuneSpeedMs: 45,
        correctionStrength: 1,
        humanize: 0.85,
        autotuneEnabled: true,
      });
      const naturalOutput = processSignal(naturalHarness, makeHarmonicTone(inputOptions));
      expect(hasNonFinite(naturalOutput)).toBe(false);

      const targetHz = 220;
      const measureDeviation = (
        signal: Float32Array,
      ): { meanCents: number; stdCents: number; modHz: number } => {
        const values: number[] = [];
        const start = Math.floor(0.55 * SR);
        const end = Math.floor(1.1 * SR);
        const windowSize = Math.floor(0.06 * SR);
        const hop = Math.floor(0.015 * SR);
        for (let pos = start; pos + windowSize <= end; pos += hop) {
          const estimate = estimatePitch(signal.subarray(pos, pos + windowSize), SR, {
            minHz: 160,
            maxHz: 300,
            windowSize,
          });
          if (estimate.hz > 0 && estimate.clarity > 0.6) {
            values.push(hzToCents(estimate.hz, targetHz));
          }
        }
        let mean = 0;
        for (const v of values) mean += v;
        mean /= Math.max(1, values.length);
        let variance = 0;
        for (const v of values) variance += (v - mean) * (v - mean);
        variance /= Math.max(1, values.length);
        // Vibrato frequency from zero-crossings of the detrended pitch contour.
        let crossings = 0;
        if (values.length > 1) {
          let prev = values[0] - mean;
          for (let i = 1; i < values.length; i++) {
            const cur = values[i] - mean;
            if ((prev < 0 && cur >= 0) || (prev >= 0 && cur < 0)) crossings++;
            prev = cur;
          }
        }
        const durationSec = ((values.length - 1) * hop) / SR;
        const modHz = durationSec > 0 ? crossings / 2 / durationSec : 0;
        return { meanCents: mean, stdCents: Math.sqrt(variance), modHz };
      };

      const hard = measureDeviation(hardOutput);
      const natural = measureDeviation(naturalOutput);

      expect(Math.abs(hard.meanCents)).toBeLessThan(8);
      expect(hard.stdCents).toBeLessThan(8);

      // Humanized tuning pulls the slow note center into tune while preserving
      // the input's natural vibrato depth and modulation rate.
      expect(Math.abs(natural.meanCents)).toBeLessThan(3.5);
      expect(natural.stdCents).toBeGreaterThan(15);
      expect(natural.stdCents).toBeGreaterThan(hard.stdCents * 2.5);
      expect(natural.stdCents).toBeLessThan(70);
      expect(natural.modHz).toBeGreaterThan(4);
      expect(natural.modHz).toBeLessThan(8);
    },
    60000,
  );

  it(
    'note-snapping hysteresis prevents chatter near a 50-cent boundary',
    () => {
      // E4 (329.63 Hz) and F4 (349.23 Hz) are adjacent semitones in C major.
      const e4 = midiToHz(64);
      const f4 = midiToHz(65);
      const boundaryHz = Math.sqrt(e4 * f4);

      const harness = createHarness({
        retuneSpeedMs: 20,
        correctionStrength: 0.8,
        humanize: 0.2,
        autotuneEnabled: true,
      });
      const seconds = 0.9;
      const n = Math.floor(seconds * SR);
      const input = new Float32Array(n);
      // Hold the pitch right on the midpoint with a slow ±3-cent wobble so
      // without hysteresis the nearest-note choice would chatter rapidly.
      let phase = 0;
      for (let i = 0; i < n; i++) {
        const t = i / SR;
        const wobble = Math.pow(2, (3 * Math.sin(2 * Math.PI * 1.7 * t)) / 1200);
        const f = boundaryHz * wobble;
        phase += (2 * Math.PI * f) / SR;
        const fade = Math.min(1, i / (0.005 * SR), (n - 1 - i) / (0.005 * SR));
        input[i] =
          (Math.sin(phase) + 0.5 * Math.sin(2 * phase + 0.2) + 0.3 * Math.sin(3 * phase + 0.5)) *
          0.15 *
          fade;
      }

      processSignal(harness, input);
      const voiced = voicedTelemetry(harness, 0.25);
      expect(voiced.length).toBeGreaterThan(10);

      let transitions = 0;
      for (let i = 1; i < voiced.length; i++) {
        if (voiced[i].targetMidi !== voiced[i - 1].targetMidi) transitions++;
      }
      expect(transitions).toBeLessThanOrEqual(2);
    },
    30000,
  );

  it(
    'tracks fast scale runs and melismas cleanly',
    () => {
      const notes = [60, 62, 64, 65, 67, 69, 71, 72];
      const dur = 0.11;
      const n = Math.floor(notes.length * dur * SR);
      const input = new Float32Array(n);
      let phase = 0;
      for (let i = 0; i < n; i++) {
        const idx = Math.min(notes.length - 1, Math.floor(i / (dur * SR)));
        const f = midiToHz(notes[idx]);
        phase += (2 * Math.PI * f) / SR;
        const local = i - idx * dur * SR;
        const env = Math.min(
          1,
          local / (0.01 * SR),
          (dur * SR - local) / (0.015 * SR),
        );
        input[i] =
          (Math.sin(phase) + 0.5 * Math.sin(2 * phase + 0.2) + 0.25 * Math.sin(3 * phase + 0.4)) *
          0.14 *
          Math.max(0, env);
      }

      const harness = createHarness({
        retuneSpeedMs: 0,
        correctionStrength: 1,
        humanize: 0,
        autotuneEnabled: true,
      });
      const output = processSignal(harness, input);
      expect(hasNonFinite(output)).toBe(false);

      const voiced = voicedTelemetry(harness, 0.05);
      const sequence: number[] = [];
      for (const msg of voiced) {
        if (sequence.length === 0 || sequence[sequence.length - 1] !== msg.targetMidi) {
          sequence.push(msg.targetMidi);
        }
      }
      expect(sequence).toEqual(notes);

      for (let idx = 0; idx < notes.length; idx++) {
        const a = Math.floor((idx * dur + 0.045) * SR);
        const b = Math.floor((idx * dur + 0.095) * SR);
        const targetHz = midiToHz(notes[idx]);
        const estimate = estimatePitch(output.subarray(a, b), SR, {
          minHz: targetHz * 0.75,
          maxHz: targetHz * 1.35,
          windowSize: Math.min(2048, b - a),
        });
        expect(
          Math.abs(hzToCents(estimate.hz, targetHz)),
          `scale note ${idx} (${notes[idx]})`,
        ).toBeLessThan(25);
      }
    },
    45000,
  );

  it(
    'ducking sibilant bursts passes them dry cleanly with and without DC offset',
    () => {
      for (const dcOffset of [0, 0.45]) {
        const harness = createHarness({
          retuneSpeedMs: 0,
          correctionStrength: 1,
          humanize: 0,
          autotuneEnabled: true,
        });
        const sr = harness.sampleRate;
        const vowel1 = makeHarmonicTone({
          freq: 220,
          seconds: 0.48,
          detuneCents: -55,
          sampleRate: sr,
          dcOffset,
        });
        const sibilant = makeNoiseBurst(0.12, 0.22, sr, dcOffset);
        const vowel2 = makeHarmonicTone({
          freq: 220,
          seconds: 0.42,
          detuneCents: -55,
          sampleRate: sr,
          dcOffset,
        });
        const input = concatSignals(vowel1, sibilant, vowel2);
        const output = processSignal(harness, input);
        expect(hasNonFinite(output)).toBe(false);
        expect(maxAbs(output)).toBeLessThan(1.5);

        const burstStart = vowel1.length;
        const burstEnd = burstStart + sibilant.length;
        // Give the sibilance duck ~20 ms to fade wet out, then check the rest of the burst.
        const checkStart = burstStart + Math.floor(0.02 * sr);
        const checkEnd = burstEnd - Math.floor(0.005 * sr);
        const corr = acCorrelation(output, input, checkStart, checkEnd);
        expect(corr, `sibilant correlation with dc=${dcOffset}`).toBeGreaterThan(0.92);
        const inRms = rmsOf(input, checkStart, checkEnd);
        const outRms = rmsOf(output, checkStart, checkEnd);
        expect(outRms).toBeGreaterThan(inRms * 0.78);
        expect(outRms).toBeLessThan(inRms * 1.25);

        // No clicks at vowel -> sibilant -> vowel boundaries.
        expect(maxSampleStep(output)).toBeLessThan(maxSampleStep(input) * 1.15 + 0.01);

        // The following vowel should re-engage the pitch shifter and snap to A3.
        const tail = output.subarray(
          burstEnd + Math.floor(0.18 * sr),
          burstEnd + Math.floor(0.38 * sr),
        );
        const estimate = estimatePitch(tail, sr, {
          minHz: 160,
          maxHz: 300,
          windowSize: 2048,
        });
        expect(estimate.clarity).toBeGreaterThan(0.65);
        expect(Math.abs(hzToCents(estimate.hz, 220))).toBeLessThan(20);
      }
    },
    45000,
  );

  it(
    'near-unison stays transparent while 8-cent detune is fully shifted (no comb filtering)',
    () => {
      for (const detune of [0, 1]) {
        const harness = createHarness({
          retuneSpeedMs: 0,
          correctionStrength: 1,
          humanize: 0,
          autotuneEnabled: true,
        });
        const input = makeHarmonicTone({
          freq: 440,
          seconds: 0.9,
          detuneCents: detune,
          harmonics: [1],
          sampleRate: SR,
        });
        const output = processSignal(harness, input);
        const start = Math.floor(0.4 * SR);
        const end = Math.floor(0.85 * SR);
        const corr = correlation(output, input, start, end);
        expect(corr, `transparency at ${detune} cents`).toBeGreaterThan(0.999);
        const inRms = rmsOf(input, start, end);
        const outRms = rmsOf(output, start, end);
        expect(outRms / inRms).toBeGreaterThan(0.98);
        expect(outRms / inRms).toBeLessThan(1.02);
      }

      {
        const harness = createHarness({
          retuneSpeedMs: 0,
          correctionStrength: 1,
          humanize: 0,
          autotuneEnabled: true,
        });
        const input = makeHarmonicTone({
          freq: 440,
          seconds: 0.9,
          detuneCents: 8,
          harmonics: [1],
          sampleRate: SR,
        });
        const output = processSignal(harness, input);
        const start = Math.floor(0.4 * SR);
        const end = Math.floor(0.8 * SR);
        const region = output.subarray(start, end);
        const estimate = estimatePitch(region, SR, {
          minHz: 300,
          maxHz: 600,
          windowSize: 2048,
        });
        expect(estimate.clarity).toBeGreaterThan(0.95);
        expect(Math.abs(hzToCents(estimate.hz, 440))).toBeLessThan(3);
        // Full-wet shifted output must not be a zero-delay dry/shifted comb blend.
        expect(correlation(output, input, start, end)).toBeLessThan(0.7);
        const inRms = rmsOf(input, start, end);
        const outRms = rmsOf(output, start, end);
        expect(outRms / inRms).toBeGreaterThan(0.8);
        expect(outRms / inRms).toBeLessThan(1.25);
      }
    },
    45000,
  );

  it(
    'supports 44.1, 48 and 96 kHz including 82 Hz bass at 96 kHz',
    () => {
      const cases = [
        { sampleRate: 44100, hz: 82.41, cents: 35, targetMidi: 40 },
        { sampleRate: 44100, hz: 440, cents: -40, targetMidi: 69 },
        { sampleRate: 48000, hz: 110, cents: 45, targetMidi: 45 },
        { sampleRate: 48000, hz: 220, cents: -50, targetMidi: 57 },
        { sampleRate: 96000, hz: 82.41, cents: -35, targetMidi: 40 },
        { sampleRate: 96000, hz: 220, cents: 45, targetMidi: 57 },
        { sampleRate: 96000, hz: 1174.66, cents: 25, targetMidi: 86 },
      ];
      for (const c of cases) {
        const harness = createHarness(
          { retuneSpeedMs: 0, correctionStrength: 1, humanize: 0, autotuneEnabled: true },
          c.sampleRate,
        );
        const input = makeHarmonicTone({
          freq: c.hz,
          seconds: 0.78,
          detuneCents: c.cents,
          sampleRate: c.sampleRate,
        });
        const output = processSignal(harness, input);
        expect(hasNonFinite(output)).toBe(false);
        const targetHz = midiToHz(c.targetMidi);
        const start = Math.floor(0.46 * c.sampleRate);
        const end = Math.floor(0.74 * c.sampleRate);
        const estimate = estimatePitch(output.subarray(start, end), c.sampleRate, {
          minHz: targetHz * 0.6,
          maxHz: targetHz * 1.6,
          windowSize: Math.min(4096, Math.floor(0.28 * c.sampleRate)),
        });
        expect(estimate.clarity, `${c.hz} Hz @ ${c.sampleRate} clarity`).toBeGreaterThan(0.9);
        expect(
          Math.abs(hzToCents(estimate.hz, targetHz)),
          `${c.hz} Hz @ ${c.sampleRate}`,
        ).toBeLessThan(2);
      }
    },
    90000,
  );

  it(
    'handles low-latency window mode cleanly',
    () => {
      const harness = createHarness({
        retuneSpeedMs: 0,
        correctionStrength: 1,
        humanize: 0,
        autotuneEnabled: true,
        lowLatencyWindow: true,
      });
      const input = makeHarmonicTone({
        freq: 220,
        seconds: 0.75,
        detuneCents: -40,
        sampleRate: SR,
      });
      const output = processSignal(harness, input);
      expect(hasNonFinite(output)).toBe(false);
      const region = output.subarray(Math.floor(0.45 * SR), Math.floor(0.7 * SR));
      const estimate = estimatePitch(region, SR, {
        minHz: 150,
        maxHz: 300,
        windowSize: 4096,
      });
      expect(estimate.clarity).toBeGreaterThan(0.9);
      expect(Math.abs(hzToCents(estimate.hz, 220))).toBeLessThan(2);
    },
    30000,
  );

  it(
    'stays finite and recovers under silence, clipping, DC, NaN/Inf, impulses and config changes',
    () => {
      // Silence.
      {
        const harness = createHarness({
          retuneSpeedMs: 0,
          correctionStrength: 1,
          humanize: 0,
          autotuneEnabled: true,
        });
        const silence = new Float32Array(Math.floor(0.5 * SR));
        const output = processSignal(harness, silence);
        expect(hasNonFinite(output)).toBe(false);
        expect(maxAbs(output)).toBe(0);
        const last = harness.telemetry[harness.telemetry.length - 1];
        expect(last.gateOpen).toBe(false);
        expect(last.voiced).toBe(false);
      }

      // Full-scale clipping + heavy DC offset.
      {
        const harness = createHarness({
          retuneSpeedMs: 0,
          correctionStrength: 1,
          humanize: 0,
          autotuneEnabled: true,
        });
        const input = makeHarmonicTone({
          freq: 330,
          seconds: 0.6,
          amp: 1.2,
          detuneCents: 30,
          dcOffset: 0.5,
          sampleRate: SR,
        });
        for (let i = 0; i < input.length; i++) {
          input[i] = Math.max(-1.5, Math.min(1.5, input[i]));
        }
        const output = processSignal(harness, input);
        expect(hasNonFinite(output)).toBe(false);
        expect(maxAbs(output)).toBeLessThan(2.5);
      }

      // NaN / Infinity injection followed by recovery.
      {
        const harness = createHarness({
          retuneSpeedMs: 0,
          correctionStrength: 1,
          humanize: 0,
          autotuneEnabled: true,
        });
        const input = makeHarmonicTone({
          freq: 220,
          seconds: 0.65,
          detuneCents: -40,
          sampleRate: SR,
        });
        for (let i = Math.floor(0.1 * SR); i < Math.floor(0.1 * SR) + 50; i++) {
          input[i] = NaN;
        }
        for (let i = Math.floor(0.15 * SR); i < Math.floor(0.15 * SR) + 50; i++) {
          input[i] = i % 2 === 0 ? Infinity : -Infinity;
        }
        const output = processSignal(harness, input);
        expect(hasNonFinite(output)).toBe(false);
        expect(maxAbs(output)).toBeLessThan(1.6);
        const region = output.subarray(Math.floor(0.38 * SR), Math.floor(0.6 * SR));
        const estimate = estimatePitch(region, SR, {
          minHz: 160,
          maxHz: 300,
          windowSize: 4096,
        });
        expect(estimate.clarity).toBeGreaterThan(0.7);
        expect(Math.abs(hzToCents(estimate.hz, 220))).toBeLessThan(10);
      }

      // Step impulses.
      {
        const harness = createHarness({
          retuneSpeedMs: 0,
          correctionStrength: 1,
          humanize: 0,
          autotuneEnabled: true,
        });
        const input = new Float32Array(4800);
        input[100] = 1;
        input[2000] = -1;
        const output = processSignal(harness, input);
        expect(hasNonFinite(output)).toBe(false);
        expect(maxAbs(output)).toBeLessThan(1.5);
      }

      // Rapid configuration changes mid-note.
      {
        const harness = createHarness({
          retuneSpeedMs: 0,
          correctionStrength: 1,
          humanize: 0,
          autotuneEnabled: true,
        });
        const input = makeHarmonicTone({
          freq: 220,
          seconds: 1.0,
          detuneCents: 45,
          sampleRate: SR,
        });
        const output = new Float32Array(input.length);
        const inChunk = new Float32Array(QUANTUM);
        const outChunk = new Float32Array(QUANTUM);
        for (let offset = 0; offset < input.length; offset += QUANTUM) {
          const len = Math.min(QUANTUM, input.length - offset);
          inChunk.fill(0);
          inChunk.set(input.subarray(offset, offset + len));
          outChunk.fill(0);
          harness.sandbox.currentTime = offset / SR;
          if (offset === Math.floor(0.25 * SR)) {
            sendConfig(harness, {
              autotuneEnabled: false,
              keyRoot: 2,
              scaleIntervals: [0, 2, 4, 7, 9],
              retuneSpeedMs: 30,
              correctionStrength: 0.5,
              humanize: 0.6,
              lowLatencyWindow: true,
            });
          }
          if (offset === Math.floor(0.5 * SR)) {
            sendConfig(harness, {
              autotuneEnabled: true,
              keyRoot: 0,
              scaleIntervals: [0, 2, 4, 5, 7, 9, 11],
              retuneSpeedMs: 0,
              correctionStrength: 1,
              humanize: 0,
              lowLatencyWindow: false,
            });
          }
          harness.processor.process([[inChunk]], [[outChunk]]);
          output.set(outChunk.subarray(0, len), offset);
        }
        expect(hasNonFinite(output)).toBe(false);
        expect(maxSampleStep(output)).toBeLessThan(maxSampleStep(input) * 1.5 + 0.02);
        const region = output.subarray(Math.floor(0.65 * SR), Math.floor(0.9 * SR));
        const estimate = estimatePitch(region, SR, {
          minHz: 160,
          maxHz: 300,
          windowSize: 4096,
        });
        expect(estimate.clarity).toBeGreaterThan(0.8);
        expect(Math.abs(hzToCents(estimate.hz, 220))).toBeLessThan(10);
      }
    },
    60000,
  );

  it(
    'supports multi-channel outputs and short input chunks cleanly',
    () => {
      const harness = createHarness({
        retuneSpeedMs: 0,
        correctionStrength: 1,
        humanize: 0,
        autotuneEnabled: true,
      });
      const input = makeHarmonicTone({
        freq: 220,
        seconds: 0.3,
        detuneCents: 40,
        sampleRate: SR,
      });
      const inChunk = new Float32Array(64);
      const outLeft = new Float32Array(QUANTUM);
      const outRight = new Float32Array(QUANTUM);
      const inputs = [[inChunk]];
      const outputs = [[outLeft, outRight]];
      let nonzero = false;

      for (let offset = 0; offset < input.length; offset += QUANTUM) {
        const len = Math.min(64, input.length - offset);
        inChunk.fill(0);
        inChunk.set(input.subarray(offset, offset + len));
        outLeft.fill(0);
        outRight.fill(0);
        harness.sandbox.currentTime = offset / SR;
        harness.processor.process(inputs, outputs);
        for (let i = 0; i < QUANTUM; i++) {
          expect(Number.isFinite(outLeft[i])).toBe(true);
          expect(Number.isFinite(outRight[i])).toBe(true);
          expect(outRight[i]).toBe(outLeft[i]);
          if (Math.abs(outLeft[i]) > 1e-4) nonzero = true;
        }
      }
      expect(nonzero).toBe(true);
    },
    30000,
  );

  it(
    'bypass (autotuneEnabled false) passes the dry signal cleanly with zero latency',
    () => {
      const harness = createHarness({ autotuneEnabled: false });
      const sr = harness.sampleRate;
      const input = makeHarmonicTone({
        freq: 220,
        seconds: 0.7,
        detuneCents: -60,
        sampleRate: sr,
      });
      const output = processSignal(harness, input);
      expect(hasNonFinite(output)).toBe(false);

      const start = Math.floor(0.1 * sr);
      const corr = correlation(output, input, start);
      expect(corr).toBeGreaterThan(0.999);
      let maxDiff = 0;
      for (let i = start; i < input.length; i++) {
        const diff = Math.abs(output[i] - input[i]);
        if (diff > maxDiff) maxDiff = diff;
      }
      expect(maxDiff).toBeLessThan(0.002);
      // Zero-latency bypass: no pitch shift is applied (still 60 cents flat).
      const estimate = estimatePitch(output.subarray(start), sr, {
        minHz: 160,
        maxHz: 300,
        windowSize: 4096,
      });
      expect(hzToCents(estimate.hz, 220)).toBeLessThan(-45);
    },
    30000,
  );

  it(
    'locks accurately on breathy/noisy vocals including 95 Hz bass without octave glitches',
    () => {
      const cases = [
        {
          label: '95 Hz bass +16 dB breath noise',
          freq: 95,
          cents: 25,
          targetMidi: 43, // G2 (98 Hz) in C major
          snrDb: 16,
          seconds: 1.0,
          harmonics: [1, 0.6, 0.35, 0.2, 0.1],
          seed: 0x13579bdf,
        },
        {
          label: '220 Hz +15 dB breath noise',
          freq: 220,
          cents: -35,
          targetMidi: 57, // A3 (220 Hz)
          snrDb: 15,
          seconds: 0.92,
          harmonics: [1, 0.55, 0.32, 0.2, 0.12, 0.07],
          seed: 0x2468ace1,
        },
        {
          label: '440 Hz +18 dB breath noise',
          freq: 440,
          cents: 30,
          targetMidi: 69, // A4 (440 Hz)
          snrDb: 18,
          seconds: 0.86,
          harmonics: [1, 0.55, 0.32, 0.2, 0.12, 0.07],
          seed: 0x31415927,
        },
      ];
      let worstCents = 0;

      for (const c of cases) {
        const harness = createHarness(
          {
            retuneSpeedMs: 0,
            correctionStrength: 1,
            humanize: 0,
            autotuneEnabled: true,
          },
          SR,
        );
        const input = makeBreathyVocal({
          freq: c.freq,
          seconds: c.seconds,
          harmonics: c.harmonics,
          detuneCents: c.cents,
          snrDb: c.snrDb,
          noiseLowHz: 400,
          noiseHighHz: 7000,
          seed: c.seed,
          sampleRate: SR,
        });
        const output = processSignal(harness, input);
        expect(hasNonFinite(output), c.label).toBe(false);
        expect(maxAbs(output), c.label).toBeLessThan(1.5);

        const targetHz = midiToHz(c.targetMidi);
        const inputHz = c.freq * Math.pow(2, c.cents / 1200);
        const start = Math.floor(0.5 * SR);
        const end = Math.floor((c.seconds - 0.08) * SR);
        const estimate = estimatePitch(output.subarray(start, end), SR, {
          minHz: targetHz * 0.6,
          maxHz: targetHz * 1.6,
          windowSize: 4096,
        });
        expect(estimate.clarity, `${c.label}: output clarity`).toBeGreaterThan(0.45);
        const errCents = Math.abs(hzToCents(estimate.hz, targetHz));
        worstCents = Math.max(worstCents, errCents);
        expect(
          errCents,
          `${c.label}: output ${estimate.hz.toFixed(2)} Hz vs ${targetHz.toFixed(2)} Hz (${errCents.toFixed(2)} c)`,
        ).toBeLessThan(4);

        const clean = harmonicMetrics(output, SR, targetHz, start, end, 8);
        expect(clean.harmonicRatio, `${c.label}: harmonic ratio`).toBeGreaterThan(0.9);
        expect(clean.thdPercent, `${c.label}: THD`).toBeLessThan(30);

        // Telemetry must stay locked to the intended scale note with no octave
        // jumps into sub-harmonic/harmonic tracking.
        const voiced = voicedTelemetry(harness, 0.3);
        expect(voiced.length, `${c.label}: voiced telemetry`).toBeGreaterThan(3);
        for (const msg of voiced) {
          expect(msg.targetMidi, `${c.label}: target flip`).toBe(c.targetMidi);
          const detectErr = Math.abs(hzToCents(msg.detectedHz, inputHz));
          expect(
            detectErr,
            `${c.label}: detected ${msg.detectedHz.toFixed(2)} Hz vs input ${inputHz.toFixed(2)} Hz`,
          ).toBeLessThan(70);
        }
      }
      expect(worstCents).toBeLessThan(4);
    },
    60000,
  );

  it(
    'ducks realistic band-limited sibilants and plosive transients dry without clicks',
    () => {
      const cases = [
        {
          label: 's (5-9 kHz)',
          kind: 's',
          lowHz: 5000,
          highHz: 9000,
          seconds: 0.12,
          rms: 0.13,
          seed: 0x11112222,
        },
        {
          label: 'sh (2.5-5 kHz)',
          kind: 'sh',
          lowHz: 2500,
          highHz: 5000,
          seconds: 0.12,
          rms: 0.15,
          seed: 0x33334444,
        },
        {
          label: 'plosive t/k (12 ms)',
          kind: 'plosive',
          lowHz: 2200,
          highHz: 7000,
          seconds: 0.012,
          rms: 0.2,
          seed: 0x55aa33cc,
        },
      ];
      const sr = SR;

      for (const c of cases) {
        const harness = createHarness({
          retuneSpeedMs: 0,
          correctionStrength: 1,
          humanize: 0,
          autotuneEnabled: true,
        });
        const vowel1 = makeHarmonicTone({
          freq: 220,
          seconds: 0.48,
          detuneCents: -55,
          sampleRate: sr,
        });
        const consonant =
          c.kind === 'plosive'
            ? makePlosiveBurst(c.seconds, c.rms, sr, c.seed)
            : makeBandNoise(c.seconds, c.lowHz, c.highHz, c.rms, sr, c.seed, 0.8);
        const vowel2 = makeHarmonicTone({
          freq: 220,
          seconds: 0.42,
          detuneCents: -55,
          sampleRate: sr,
        });
        const input = concatSignals(vowel1, consonant, vowel2);
        const output = processSignal(harness, input);
        expect(hasNonFinite(output), c.label).toBe(false);
        expect(maxAbs(output), c.label).toBeLessThan(1.5);

        const burstStart = vowel1.length;
        const burstEnd = burstStart + consonant.length;
        // Check the settled portion of the consonant: real sibilants/plosives
        // must duck quickly and pass through essentially dry.
        const settleMs = c.kind === 'plosive' ? 5 : 10;
        const checkStart = burstStart + Math.floor((settleMs / 1000) * sr);
        const checkEnd = burstEnd - Math.floor(0.001 * sr);
        const corr = acCorrelation(output, input, checkStart, checkEnd);
        const inRms = rmsOf(input, checkStart, checkEnd);
        const outRms = rmsOf(output, checkStart, checkEnd);

        expect(
          corr,
          `${c.label}: dry correlation ${corr.toFixed(4)}`,
        ).toBeGreaterThan(0.85);
        expect(outRms, `${c.label}: level`).toBeGreaterThan(inRms * 0.78);
        expect(outRms, `${c.label}: level`).toBeLessThan(inRms * 1.25);

        // Click-free boundaries and overall signal.
        const inputStep = maxSampleStep(input);
        const outputStep = maxSampleStep(output);
        expect(outputStep, `${c.label}: click step`).toBeLessThan(inputStep * 1.15 + 0.01);
        const boundaryWindow = Math.floor(0.004 * sr);
        const boundaryStep = (signal: Float32Array, idx: number): number => {
          let max = 0;
          const from = Math.max(1, idx - boundaryWindow);
          const to = Math.min(signal.length, idx + boundaryWindow);
          for (let i = from; i < to; i++) {
            const d = Math.abs(signal[i] - signal[i - 1]);
            if (d > max) max = d;
          }
          return max;
        };
        const inBoundary = Math.max(
          boundaryStep(input, burstStart),
          boundaryStep(input, burstEnd),
        );
        const outBoundary = Math.max(
          boundaryStep(output, burstStart),
          boundaryStep(output, burstEnd),
        );
        expect(
          outBoundary,
          `${c.label}: boundary step ${outBoundary.toFixed(4)} vs input ${inBoundary.toFixed(4)}`,
        ).toBeLessThan(inBoundary * 1.25 + 0.01);

        // Following vowel must re-engage the shifter and snap to A3.
        const tail = output.subarray(
          burstEnd + Math.floor(0.18 * sr),
          burstEnd + Math.floor(0.38 * sr),
        );
        const estimate = estimatePitch(tail, sr, {
          minHz: 160,
          maxHz: 300,
          windowSize: 2048,
        });
        expect(estimate.clarity, `${c.label}: vowel2 clarity`).toBeGreaterThan(0.65);
        expect(
          Math.abs(hzToCents(estimate.hz, 220)),
          `${c.label}: vowel2 pitch`,
        ).toBeLessThan(10);
      }
    },
    60000,
  );

  it(
    'keeps the noise gate closed on silence with a constant DC offset',
    () => {
      const harness = createHarness({
        retuneSpeedMs: 0,
        correctionStrength: 1,
        humanize: 0,
        autotuneEnabled: true,
      });
      const input = new Float32Array(Math.floor(1.2 * SR));
      input.fill(0.15); // ~ -16.5 dBFS DC offset
      const output = processSignal(harness, input);
      expect(hasNonFinite(output)).toBe(false);

      const last = harness.telemetry[harness.telemetry.length - 1];
      expect(last.gateOpen).toBe(false);
      expect(last.voiced).toBe(false);
      expect(last.rms).toBeLessThan(0.001);

      // After the brief DC-blocker start-up transient the gate must stay closed.
      const settledTelemetry = harness.telemetry.filter((msg) => msg.timestamp >= 0.15);
      expect(settledTelemetry.length).toBeGreaterThan(0);
      expect(settledTelemetry.every((msg) => !msg.gateOpen)).toBe(true);

      // Output must decay toward zero once the gate releases.
      const earlyRms = rmsOf(output, Math.floor(0.02 * SR), Math.floor(0.08 * SR));
      const lateRms = rmsOf(output, Math.floor(1.1 * SR), input.length);
      expect(lateRms).toBeLessThan(Math.max(1e-7, earlyRms * 0.02));
      expect(lateRms).toBeLessThan(1e-5);
    },
    30000,
  );

  it(
    'holds a fading note tail through a real-mic clarity dip without dropping pitch',
    () => {
      const sr = SR;
      const lockSec = 0.45;
      const fadeSec = 0.35;
      const totalSec = lockSec + fadeSec;
      const dipStart = 0.56;
      const dipEnd = 0.63;
      const dipRamp = 0.015;
      const noisePeakRms = 0.08;
      const input = makeContourTone({
        freq: 220,
        seconds: totalSec,
        sampleRate: sr,
        centsAt: () => -40,
        ampAt: (t) =>
          t <= lockSec
            ? 1
            : Math.pow(10, (-18 * Math.min(1, (t - lockSec) / fadeSec)) / 20),
        noise: {
          lowHz: 400,
          highHz: 3000,
          rmsAt: (t) => {
            if (t <= dipStart - dipRamp || t >= dipEnd + dipRamp) return 0;
            if (t < dipStart) {
              return noisePeakRms * smoothstep01((t - (dipStart - dipRamp)) / dipRamp);
            }
            if (t <= dipEnd) return noisePeakRms;
            return noisePeakRms * (1 - smoothstep01((t - dipEnd) / dipRamp));
          },
          seed: 0x1234abcd,
        },
      });

      // Confirm the synthesized input actually has an NSDF clarity dip.
      let minInputClarity = 1;
      let dipSamples = 0;
      for (
        let p = Math.floor(0.48 * sr);
        p + 1024 <= Math.floor(0.75 * sr);
        p += Math.floor(0.01 * sr)
      ) {
        const est = estimatePitch(input.subarray(p, p + 1024), sr, {
          minHz: 160,
          maxHz: 300,
          windowSize: 1024,
        });
        if (est.clarity < minInputClarity) minInputClarity = est.clarity;
        if (est.clarity >= 0.30 && est.clarity <= 0.50) dipSamples++;
      }
      expect(minInputClarity).toBeGreaterThan(0.25);
      expect(minInputClarity).toBeLessThan(0.5);
      expect(dipSamples).toBeGreaterThanOrEqual(5);

      const harness = createHarness({
        retuneSpeedMs: 28,
        correctionStrength: 1,
        humanize: 0.28,
        autotuneEnabled: true,
      });
      const output = processSignal(harness, input);
      expect(hasNonFinite(output)).toBe(false);
      expect(maxAbs(output)).toBeLessThan(1.5);

      // Voicing must never let go of the held A3 during the tail/dip.
      const tailTelemetry = harness.telemetry.filter((msg) => msg.timestamp >= 0.25);
      expect(tailTelemetry.length).toBeGreaterThan(15);
      for (const msg of tailTelemetry) {
        expect(msg.gateOpen).toBe(true);
        expect(msg.voiced, `voiced dropped at ${msg.timestamp.toFixed(3)}s`).toBe(true);
        expect(msg.targetMidi).toBe(57);
        expect(msg.targetHz).toBeCloseTo(220, 1);
        // Correction ratio must stay engaged (~+1.023x for -40 cents) and
        // never snap back to 1.0 (the untuned dry tail) during the dip.
        expect(msg.pitchRatio, `ratio release at ${msg.timestamp.toFixed(3)}s`).toBeGreaterThan(
          1.015,
        );
      }

      // Output pitch must stay locked to 220 Hz (<3 cents) through the tail.
      let worstTailCents = 0;
      let tailWindows = 0;
      for (const [a, b] of [
        [0.45, 0.55],
        [0.66, 0.79],
      ] as const) {
        const region = output.subarray(Math.floor(a * sr), Math.floor(b * sr));
        const est = estimatePitch(region, sr, {
          minHz: 160,
          maxHz: 300,
          windowSize: Math.min(4096, region.length),
        });
        tailWindows++;
        const err = Math.abs(hzToCents(est.hz, 220));
        if (err > worstTailCents) worstTailCents = err;
        expect(est.clarity, `tail clarity at ${a}-${b}s`).toBeGreaterThan(0.7);
        expect(
          err,
          `tail pitch at ${a}-${b}s: ${est.hz.toFixed(2)} Hz (${err.toFixed(2)}c)`,
        ).toBeLessThan(3);
      }
      expect(tailWindows).toBe(2);
    },
    45000,
  );

  it(
    'latches wet engagement across a 0-cent crossing with no mid-note disengagement',
    () => {
      const sr = SR;
      const seconds = 1.18;
      const contour = (t: number): number => {
        if (t < 0.35) return -35;
        if (t < 0.43) return -35 * (1 - smoothstep01((t - 0.35) / 0.08));
        if (t < 0.78) return 0;
        if (t < 0.9) return 15 * smoothstep01((t - 0.78) / 0.12);
        return 15;
      };
      const input = makeContourTone({
        freq: 220,
        seconds,
        sampleRate: sr,
        centsAt: contour,
      });
      const harness = createHarness({
        retuneSpeedMs: 28,
        correctionStrength: 0.9,
        humanize: 0.28,
        autotuneEnabled: true,
      });

      let engagedSeen = false;
      let disengagements = 0;
      let minHeldWetMix = 1;
      const output = processSignalObserved(harness, input, (offset, processor) => {
        const t = offset / sr;
        const state = processor as unknown as { wetEngaged: boolean; wetMix: number };
        if (state.wetEngaged) engagedSeen = true;
        else if (engagedSeen && t >= 0.12 && t <= seconds - 0.02) disengagements++;
        if (t >= 0.2 && t <= 1.05) {
          minHeldWetMix = Math.min(minHeldWetMix, state.wetMix);
        }
      });
      expect(hasNonFinite(output)).toBe(false);
      expect(engagedSeen).toBe(true);
      expect(disengagements, 'wetEngaged disengaged mid-note').toBe(0);
      expect(minHeldWetMix).toBeGreaterThan(0.95);

      // Click-free / no timing jump when crossing 0 cents.
      expect(maxSampleStep(output)).toBeLessThan(maxSampleStep(input) * 1.5 + 0.02);

      // Output pitch stays locked to 220 Hz through flat, 0-cent and sharp regions.
      for (const [label, a, b] of [
        ['flat', 0.18, 0.34],
        ['zero-crossing hold', 0.47, 0.76],
        ['sharp drift', 1.05, 1.15],
      ] as const) {
        const region = output.subarray(Math.floor(a * sr), Math.floor(b * sr));
        const est = estimatePitch(region, sr, {
          minHz: 160,
          maxHz: 300,
          windowSize: Math.min(4096, region.length),
        });
        expect(est.clarity, `${label} clarity`).toBeGreaterThan(0.8);
        expect(
          Math.abs(hzToCents(est.hz, 220)),
          `${label} pitch ${est.hz.toFixed(2)} Hz`,
        ).toBeLessThan(4);
      }
    },
    45000,
  );

  it(
    'holds note lock through wide ±75 cent vibrato without neighbor flips',
    () => {
      const input = makeHarmonicTone({
        freq: 220,
        seconds: 1.4,
        detuneCents: -20,
        vibratoCents: 75,
        vibratoHz: 5.5,
        sampleRate: SR,
      });
      const harness = createHarness({
        retuneSpeedMs: 28,
        correctionStrength: 0.9,
        humanize: 0.28,
        autotuneEnabled: true,
      });
      const output = processSignal(harness, input);
      expect(hasNonFinite(output)).toBe(false);
      expect(maxAbs(output)).toBeLessThan(1.5);

      const voiced = voicedTelemetry(harness, 0.2);
      expect(voiced.length).toBeGreaterThan(20);
      let flips = 0;
      let lastTarget: number | null = null;
      for (const msg of voiced) {
        if (msg.targetMidi !== 57) flips++;
        if (lastTarget !== null && msg.targetMidi !== lastTarget) flips++;
        lastTarget = msg.targetMidi;
      }
      expect(flips, 'erroneous neighbor-note flips during wide vibrato').toBe(0);
    },
    45000,
  );

  it(
    'locks and holds room-mic moderate-clarity vocals without voicing flicker',
    () => {
      const sr = SR;
      const input = makeBreathyVocal({
        freq: 220,
        seconds: 1.1,
        detuneCents: -35,
        snrDb: 11,
        noiseLowHz: 250,
        noiseHighHz: 6000,
        seed: 0x51ee7a11,
        sampleRate: sr,
      });
      const harness = createHarness({
        retuneSpeedMs: 28,
        correctionStrength: 0.9,
        humanize: 0.28,
        autotuneEnabled: true,
      });
      const output = processSignal(harness, input);
      expect(hasNonFinite(output)).toBe(false);
      expect(maxAbs(output)).toBeLessThan(1.5);

      const firstVoiced = harness.telemetry.find((msg) => msg.voiced);
      expect(firstVoiced).toBeDefined();
      expect(firstVoiced!.timestamp).toBeLessThan(0.25);

      const steady = harness.telemetry.filter((msg) => msg.timestamp >= 0.25 && msg.gateOpen);
      expect(steady.length).toBeGreaterThan(25);
      for (const msg of steady) {
        expect(msg.voiced, `voicing flicker at ${msg.timestamp.toFixed(3)}s`).toBe(true);
        expect(msg.targetMidi).toBe(57);
      }

      const region = output.subarray(Math.floor(0.55 * sr), Math.floor(1.02 * sr));
      const est = estimatePitch(region, sr, {
        minHz: 160,
        maxHz: 300,
        windowSize: 4096,
      });
      expect(est.clarity).toBeGreaterThan(0.45);
      const err = Math.abs(hzToCents(est.hz, 220));
      expect(err, `room-mic output ${est.hz.toFixed(2)} Hz (${err.toFixed(2)}c)`).toBeLessThan(4);
    },
    45000,
  );

  it(
    'meets real-time CPU budget at 48 and 96 kHz',
    () => {
      for (const sampleRate of [48000, 96000]) {
        const harness = createHarness(
          {
            retuneSpeedMs: 0,
            correctionStrength: 1,
            humanize: 0,
            autotuneEnabled: true,
          },
          sampleRate,
        );
        // 1.1 s signal: first 0.1 s warm-up, then 1.0 s timed (worst-case hop
        // workload since 220 Hz exercises both fast and low detection windows).
        const input = makeHarmonicTone({
          freq: 220,
          seconds: 1.1,
          detuneCents: 30,
          sampleRate,
        });
        const inChunk = new Float32Array(QUANTUM);
        const outChunk = new Float32Array(QUANTUM);
        const inputs = [[inChunk]];
        const outputs = [[outChunk]];
        const warmupQuanta = Math.floor((0.1 * sampleRate) / QUANTUM);
        const timedQuanta = Math.floor((1.0 * sampleRate) / QUANTUM);

        const runQuantum = (offset: number): void => {
          for (let i = 0; i < QUANTUM; i++) inChunk[i] = input[offset + i] ?? 0;
          outChunk.fill(0);
          harness.sandbox.currentTime = offset / sampleRate;
          harness.processor.process(inputs, outputs);
        };

        for (let q = 0; q < warmupQuanta; q++) runQuantum(q * QUANTUM);

        const timedStart = warmupQuanta * QUANTUM;
        const t0 = performance.now();
        for (let q = 0; q < timedQuanta; q++) {
          runQuantum(timedStart + q * QUANTUM);
        }
        const elapsedMs = performance.now() - t0;
        const msPerQuantum = elapsedMs / timedQuanta;
        expect(
          msPerQuantum,
          `${sampleRate} Hz CPU: ${msPerQuantum.toFixed(4)} ms/quantum (${elapsedMs.toFixed(1)} ms / ${timedQuanta} quanta)`,
        ).toBeLessThan(0.8);
      }
    },
    30000,
  );
});
