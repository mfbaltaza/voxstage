/* eslint-disable no-undef */
/**
 * VOXSTAGE — Real-Time Autotune AudioWorkletProcessor
 * ---------------------------------------------------
 * Plain ES module (no imports, no TypeScript). Runs on the audio render thread.
 *
 * Signal path inside the processor:
 *   input (finite-sanitised) -> RMS / noise gate (hysteresis + smooth attack/release)
 *         -> DC-blocked, gently low-passed detection copy + sibilance/voicing stats
 *         -> sample-rate-scaled dual-window MPM (McLeod Pitch Method / NSDF)
 *            (decimated coarse scans + full-rate refinement for low notes and for
 *             high sample rates; 2x/3x sub-harmonic reinforcement checks)
 *         -> scale snapping (keyRoot + scaleIntervals) with note hysteresis
 *         -> pitch-synchronous dual-tap cubic delay-line shifter (wet)
 *            (window locked to an even multiple of the period, phase-aligned swaps)
 *         -> Schmitt-trigger wet/dry engage/release x sibilance ducking x gate -> out
 *
 * All Float32Array/Int32Array scratch buffers are allocated once in the
 * constructor. process() performs zero Array/Buffer allocations; the only
 * object created is the throttled telemetry message posted every ~15 ms.
 *
 * Config messages (main thread -> worklet):
 *   { type: 'config', params: {
 *       autotuneEnabled, keyRoot, scaleIntervals, retuneSpeedMs,
 *       correctionStrength, humanize, lowLatencyWindow, gateOpenDb, gateCloseDb
 *   } }
 *
 * Telemetry messages (worklet -> main thread, every ~15 ms):
 *   { type: 'telemetry', timestamp, detectedHz, targetHz, detectedMidi,
 *     targetMidi, centsError, clarity, rms, voiced, gateOpen, pitchRatio }
 */

const TWO_PI = Math.PI * 2;
const QUANTUM = 128;

// Precomputed 2048-point Hann window table (0.5 - 0.5 * cos(2*pi*phase)) for
// lock-free per-sample dual-tap crossfading without calling Math.cos() per sample.
const HANN_LUT_SIZE = 2048;
const HANN_LUT_MASK = HANN_LUT_SIZE - 1;
const HANN_LUT = new Float32Array(HANN_LUT_SIZE);
for (let i = 0; i < HANN_LUT_SIZE; i++) {
  HANN_LUT[i] = 0.5 - 0.5 * Math.cos((TWO_PI * i) / HANN_LUT_SIZE);
}

// ---- Analysis / detection constants ----------------------------------------
const MAX_KEY_MAXIMA = 64;
const DEFAULT_SCALE_INTERVALS = [0, 2, 4, 5, 7, 9, 11]; // C major

const MAX_FAST_HZ = 1200; // highest detectable note
const MIN_FAST_HZ = 120; // lower bound of the fast window search
const MIN_LOW_HZ = 70; // lower bound of the low window search
const MAX_LOW_HZ = 160; // upper bound of the low window search
const MIN_PLAUSIBLE_HZ = 60;
const LOW_CHECK_MAX_HZ = 500; // check low window up to this fast result (2x/3x harmonics)
const REFINE_RADIUS = 4; // full-rate NSDF refinement neighborhood (+/- samples)

const CLARITY_DETECT_FLOOR = 0.38; // minimum NSDF peak height worth considering
const CLARITY_ENTER = 0.58; // clarity required to enter a voiced state
const CLARITY_STAY = 0.40; // lower clarity allowed to stay voiced (hysteresis)
const CLARITY_CONFIDENT = 0.55; // below this, ignore wild pitch jumps from detector noise
const VOICING_HANGOVER_SEC = 0.100; // pitch-hold across brief real-mic clarity dips
const MPM_CUTOFF = 0.88; // McLeod: first key maximum >= cutoff * highest peak wins
const SUBHARMONIC_MARGIN = 0.03; // clarity margin required to pick a 2x/3x sub-harmonic
const OCTAVE_CONFIRM_FRAMES = 3; // consecutive frames required to accept an octave jump
const OCTAVE_RATIO_LO = 1.85;
const OCTAVE_RATIO_HI = 2.16;
const RMS_FLOOR = 1e-7;

// Detection pre-filter (scratch copy only; audio output stays clean)
const DC_CUTOFF_HZ = 45;
const DETECT_LOWPASS_HZ = 3200;
const HF_CUTOFF_HZ = 3500;

// ---- Pitch snapping / humanize ---------------------------------------------
const NOTE_HYSTERESIS_SEMITONES = 0.15; // ~15 cents boundary hysteresis favoring the locked note

// ---- Pitch shifter ----------------------------------------------------------
const D_MIN = 4; // minimum delay (samples) so cubic interpolation never reads ahead of the writer
const RING_MS = 170; // delay line length (power of 2 covering >= 170 ms)
const WINDOW_LOW_LATENCY_MS = 20;
const WINDOW_NORMAL_MS = 30;
const SWAP_TIME_SEC = 0.012; // crossfade duration when retuning the shifter window
const PHASE_ERR_SWAP_THRESHOLD = 0.075; // swap window once tap separation drifts 7.5% of a period
const WINDOW_REL_SWAP_THRESHOLD = 0.10;
const MAX_TAP_WINDOW_MARGIN = 8;

// Schmitt-trigger wet/dry engagement: clean full-wet for any audible correction,
// clean dry for genuinely in-tune notes (no static partial-wet comb filtering).
const WET_ENGAGE_RATIO = 0.00203; // ~3.5 cents

function clampValue(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function nextPow2(n) {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

/**
 * 4-point Catmull-Rom / cubic Hermite read from the circular delay line.
 * Keeps high-frequency vocal detail and avoids linear-interpolation dullness.
 */
function cubicRead(ring, ringSize, mask, writeIdx, delay) {
  const p = writeIdx + ringSize - delay;
  const i1 = p | 0;
  const f = p - i1;
  const y0 = ring[(i1 - 1) & mask];
  const y1 = ring[i1 & mask];
  const y2 = ring[(i1 + 1) & mask];
  const y3 = ring[(i1 + 2) & mask];
  const c1 = 0.5 * (y2 - y0);
  const c2 = y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3;
  const c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
  return ((c3 * f + c2) * f + c1) * f + y1;
}

class AutotuneProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();

    // Global `sampleRate` of the owning AudioContext (44.1 kHz, 48 kHz, 96 kHz, ...).
    this.sr = sampleRate;

    // ---------------------------------------------------------------------
    // Sample-rate-scaled scheduling / window geometry
    // ---------------------------------------------------------------------
    const sr = this.sr;
    const srScale = Math.max(1, Math.round(sr / 48000));

    // Analysis windows defined in ms: ~21 ms fast, ~43 ms low note window.
    this.fastWindow = Math.max(256, Math.round(sr * 0.021));
    this.lowWindow = Math.max(this.fastWindow * 2, Math.round(sr * 0.043));

    // Circular analysis history (power of 2) covering the low window.
    let analysisSize = nextPow2(this.lowWindow + QUANTUM);
    if (analysisSize < 2048) analysisSize = 2048;
    this.analysisSize = analysisSize;
    this.analysisMask = analysisSize - 1;

    // Decimation factors keep per-hop work roughly sample-rate invariant.
    // Coarse low-pitch scan runs at ~24 kHz; fast scan runs at ~48 kHz.
    this.decimLow = Math.max(2, 2 * srScale);
    this.decimFast = Math.max(1, srScale);
    this.fastDecimLen = Math.max(1, Math.floor(this.fastWindow / this.decimFast));
    this.lowDecimLen = Math.max(1, Math.floor(this.lowWindow / this.decimLow));

    // Hop cadence ~10 ms independent of sample rate.
    this.hopQuanta = Math.max(1, Math.round((sr * 0.010) / QUANTUM));
    this.hopSec = (this.hopQuanta * QUANTUM) / sr;
    this.centerAlpha = 1 - Math.exp(-this.hopSec / 0.18);
    this.periodAlpha = 1 - Math.exp(-this.hopSec / 0.030);
    // Telemetry cadence ~15 ms independent of sample rate.
    this.telemetryQuanta = Math.max(1, Math.round((sr * 0.015) / QUANTUM));

    // Per-hop / low-pitch lag limits (in samples at their analysis rate).
    const srFastDec = sr / this.decimFast;
    const srLowDec = sr / this.decimLow;
    this.fastMinLag = Math.max(2, Math.floor(srFastDec / MAX_FAST_HZ));
    this.fastMaxLag = Math.min(
      this.fastDecimLen - 3,
      Math.floor(srFastDec / MIN_FAST_HZ),
    );
    this.lowMinLag = Math.max(2, Math.floor(srLowDec / MAX_LOW_HZ));
    this.lowMaxLag = Math.min(
      this.lowDecimLen - 3,
      Math.ceil(srLowDec / MIN_LOW_HZ) + 2,
    );

    // Delay line (power of 2 covering >= 170 ms; 16384 at 96 kHz).
    const ringSize = nextPow2(Math.ceil((sr * RING_MS) / 1000));
    this.ringSize = ringSize;
    this.ringMask = ringSize - 1;

    // ---------------------------------------------------------------------
    // Preallocated scratch buffers (never reallocated inside process())
    // ---------------------------------------------------------------------
    this.analysis = new Float32Array(analysisSize); // circular filtered detection history
    this.frame = new Float32Array(this.lowWindow); // linear frame extracted on hops
    this.fastDecim = new Float32Array(this.fastDecimLen + 4);
    this.lowDecim = new Float32Array(this.lowDecimLen + 4);
    this.ring = new Float32Array(ringSize);
    this.nsdfFast = new Float32Array(Math.max(8, this.fastMaxLag + 8));
    this.nsdfLow = new Float32Array(Math.max(8, this.lowMaxLag + 8));
    this.nsdfRefine = new Float32Array(Math.max(4, this.decimLow + 2) * 2 + 6);
    this.prefix = new Float32Array(this.lowWindow + 1);
    this.keyLags = new Int32Array(MAX_KEY_MAXIMA);
    this.keyVals = new Float32Array(MAX_KEY_MAXIMA);
    this.silence = new Float32Array(QUANTUM);
    this.trackRing = new Float32Array(3);
    this.scaleIntervals = new Float64Array(12);
    this.scaleLen = DEFAULT_SCALE_INTERVALS.length;
    for (let i = 0; i < DEFAULT_SCALE_INTERVALS.length; i++) {
      this.scaleIntervals[i] = DEFAULT_SCALE_INTERVALS[i];
    }

    // Reused detection result records (no per-hop allocation)
    this.fastRes = { valid: false, freq: 0, clarity: 0 };
    this.lowRes = { valid: false, freq: 0, clarity: 0 };
    this.candRes = { valid: false, freq: 0, clarity: 0 };

    // ---------------------------------------------------------------------
    // Configuration (overridable through processorOptions.config / messages)
    // ---------------------------------------------------------------------
    this.autotuneEnabled = true;
    this.keyRoot = 0;
    this.retuneSpeedMs = 45;
    this.correctionStrength = 0.78;
    this.humanize = 0.35;
    this.effectiveStrength = 0.78;
    this.gateOpenDb = -44;
    this.gateCloseDb = -54;
    this.ratioCoeff = 0.01;
    this.lowLatencyWindow = false;

    // Per-sample smoothing constants (depend only on sampleRate).
    this.wetAttackCoeff = 1 - Math.exp(-1 / (0.008 * sr)); // ~8 ms wet engage / sib recover
    this.wetReleaseCoeff = 1 - Math.exp(-1 / (0.009 * sr)); // ~9 ms in-tune release
    this.wetDuckCoeff = 1 - Math.exp(-1 / (0.004 * sr)); // ~4 ms sibilance duck
    this.corrFastCoeff = 1 - Math.exp(-1 / (0.015 * sr));
    this.corrSlowCoeff = 1 - Math.exp(-1 / (0.150 * sr));
    this.releaseCoeff = 1 - Math.exp(-1 / (0.045 * sr));
    this.gateAttackCoeff = 1 - Math.exp(-1 / (0.004 * sr));
    this.gateReleaseCoeff = 1 - Math.exp(-1 / (0.070 * sr));

    // Per-quantum smoothing coefficients expressed from quantum duration (s)
    // so gate/sibilance behaviour is sample-rate invariant.
    const quantumSec = QUANTUM / sr;
    this.sibAttackCoeff = 1 - Math.exp(-quantumSec / 0.0015);
    this.sibReleaseCoeff = 1 - Math.exp(-quantumSec / 0.010);
    this.levelSmoothCoeff = 1 - Math.exp(-quantumSec / 0.0045);

    // Detection/sibilance pre-filter coefficients
    this.dcR = Math.exp(-TWO_PI * DC_CUTOFF_HZ / sr);
    this.detectLpAlpha = 1 - Math.exp(-TWO_PI * DETECT_LOWPASS_HZ / sr);
    this.hfLpAlpha = 1 - Math.exp(-TWO_PI * HF_CUTOFF_HZ / sr);
    this.dcX1 = 0;
    this.dcY1 = 0;
    this.detectLp = 0;
    this.hfLp = 0;
    this.lastInputSample = 0;
    this.analysisWrite = 0;

    // ---------------------------------------------------------------------
    // Pitch shifter state (pitch-synchronous dual-tap cubic delay line)
    // ---------------------------------------------------------------------
    this.targetWindowSamples = (WINDOW_NORMAL_MS / 1000) * sr;
    let maxW = this.targetWindowSamples + sr / MIN_LOW_HZ + MAX_TAP_WINDOW_MARGIN;
    const ringCap = ringSize - 64;
    if (maxW > ringCap) maxW = ringCap;
    this.maxWindow = maxW;
    this.centerDelay = D_MIN + maxW * 0.5;
    this.windowSize = this.targetWindowSamples;
    this.baseDelay = this.centerDelay - this.windowSize * 0.5;
    if (this.baseDelay < D_MIN) this.baseDelay = D_MIN;
    this.writeIdx = 0;
    this.phase = 0;
    this.pendingWindow = 0;
    this.wetMix = 0;
    this.wetEngaged = false;
    this.smoothRatio = 1;
    this.corrEnv = 0;

    // Crossfade state for click-free window retuning
    this.swapActive = false;
    this.swapPos = 0;
    this.swapWindow = this.windowSize;
    this.swapBase = this.baseDelay;
    this.swapPhase = 0;
    this.swapSamples = Math.max(1, Math.round(sr * SWAP_TIME_SEC));
    this.swapStep = 1 / this.swapSamples;

    // ---------------------------------------------------------------------
    // Gate / sibilance state
    // ---------------------------------------------------------------------
    this.levelDbSmooth = -120;
    this.gateOpen = false;
    this.gateEnv = 0;
    this.rms = 0;
    this.sibEnv = 0;

    // ---------------------------------------------------------------------
    // Scheduler counters
    // ---------------------------------------------------------------------
    this.quantumCount = 0;
    this.hopCount = 0;
    this.telemetryCounter = 0;

    // ---------------------------------------------------------------------
    // Pitch tracker / musical state
    // ---------------------------------------------------------------------
    this.trackWrite = 0;
    this.octCandidate = 0;
    this.octCount = 0;
    this.lastVoicedFreq = 0;
    this.lastLowValid = false;
    this.lastLowFreq = 0;
    this.lastLowClarity = 0;
    this.voiced = false;
    this.clarity = 0;
    this.detectedHz = 0;
    this.detectedMidi = 0;
    this.targetMidi = 0;
    this.targetHz = 0;
    this.centsError = 0;

    this.lockedTargetMidi = 0;
    this.hasLockedTarget = false;
    this.centerMidi = 0;
    this.centerValid = false;
    this.lastTargetMidi = 0;
    this.smoothPeriod = 0;

    // Voicing hangover (pitch hold) + hold-aware note switching state
    this.hangoverRemain = 0;
    this.hangoverHolding = false;
    this.heldWantRatio = 1;
    this.noteSwitchPending = 0;
    this.noteSwitchCandidate = 0;

    const initialConfig =
      options && options.processorOptions && options.processorOptions.config;
    if (initialConfig) this._applyConfig(initialConfig);

    this.port.onmessage = (event) => {
      const data = event.data;
      if (data && data.type === 'config' && data.params) {
        this._applyConfig(data.params);
      }
    };
  }

  // -------------------------------------------------------------------------
  // Configuration
  // -------------------------------------------------------------------------

  _setChromaticScale() {
    for (let i = 0; i < 12; i++) this.scaleIntervals[i] = i;
    this.scaleLen = 12;
  }

  _refreshMode() {
    const sr = this.sr;
    this.targetWindowSamples = ((this.lowLatencyWindow ? WINDOW_LOW_LATENCY_MS : WINDOW_NORMAL_MS) / 1000) * sr;
    let maxW = this.targetWindowSamples + sr / MIN_LOW_HZ + MAX_TAP_WINDOW_MARGIN;
    const ringCap = this.ringSize - 64;
    if (maxW > ringCap) maxW = ringCap;
    this.maxWindow = maxW;
    this.centerDelay = D_MIN + maxW * 0.5;
  }

  _applyConfig(p) {
    const sr = this.sr;
    let keyChanged = false;
    let scaleChanged = false;

    if (typeof p.autotuneEnabled === 'boolean') {
      this.autotuneEnabled = p.autotuneEnabled;
    }

    if (typeof p.keyRoot === 'number' && Number.isFinite(p.keyRoot)) {
      const nextKey = ((Math.round(p.keyRoot) % 12) + 12) % 12;
      if (nextKey !== this.keyRoot) keyChanged = true;
      this.keyRoot = nextKey;
    }

    const rawIntervals = p.scaleIntervals;
    if (rawIntervals !== undefined && rawIntervals !== null) {
      const len = typeof rawIntervals.length === 'number' ? rawIntervals.length : 0;
      let count = 0;
      const n = Math.min(len, 12);
      for (let i = 0; i < n; i++) {
        const v = rawIntervals[i];
        if (typeof v === 'number' && Number.isFinite(v)) {
          this.scaleIntervals[count] = ((Math.round(v) % 12) + 12) % 12;
          count++;
        }
      }
      if (count > 0) this.scaleLen = count;
      else this._setChromaticScale();
      scaleChanged = true;
    }

    if (keyChanged || scaleChanged) {
      this.hasLockedTarget = false;
      this.lockedTargetMidi = 0;
      this.centerValid = false;
      this.noteSwitchPending = 0;
      this.noteSwitchCandidate = 0;
    }

    if (typeof p.retuneSpeedMs === 'number' && Number.isFinite(p.retuneSpeedMs)) {
      this.retuneSpeedMs = clampValue(p.retuneSpeedMs, 0, 250);
    }
    if (typeof p.correctionStrength === 'number' && Number.isFinite(p.correctionStrength)) {
      this.correctionStrength = clampValue(p.correctionStrength, 0, 1);
    }
    if (typeof p.humanize === 'number' && Number.isFinite(p.humanize)) {
      this.humanize = clampValue(p.humanize, 0, 1);
    }
    if (typeof p.gateOpenDb === 'number' && Number.isFinite(p.gateOpenDb)) {
      this.gateOpenDb = clampValue(p.gateOpenDb, -90, 0);
    }
    if (typeof p.gateCloseDb === 'number' && Number.isFinite(p.gateCloseDb)) {
      this.gateCloseDb = clampValue(p.gateCloseDb, -100, 0);
    }
    // Close threshold must sit below the open threshold so the gate has real hysteresis.
    if (this.gateCloseDb > this.gateOpenDb - 2) {
      this.gateCloseDb = this.gateOpenDb - 2;
    }

    // Humanize leaves a little natural life in the tuning. The main vibrato
    // preservation comes from blending instantaneous error with slow-center error.
    this.effectiveStrength = this.correctionStrength * (1 - 0.04 * this.humanize);
    let tauMs;
    if (this.retuneSpeedMs <= 0 && this.humanize <= 0) {
      // Hard tune: crisp T-Pain style snap (~2.5 ms).
      tauMs = 2.5;
    } else {
      tauMs = Math.max(2, this.retuneSpeedMs + this.humanize * 18);
    }
    const tauSec = tauMs / 1000;
    this.ratioCoeff = 1 - Math.exp(-1 / (tauSec * sr));

    if (typeof p.lowLatencyWindow === 'boolean' && p.lowLatencyWindow !== this.lowLatencyWindow) {
      this.lowLatencyWindow = p.lowLatencyWindow;
      this._refreshMode();
      this._updateDesiredWindow();
    }
  }

  // -------------------------------------------------------------------------
  // Pitch detection (McLeod Pitch Method via the Normalized Square Difference)
  // -------------------------------------------------------------------------

  /**
   * Computes NSDF for lags around [minLag .. maxLag] over buf[offset .. offset+W-1]
   * and picks the pitch with the McLeod rule (+ 2x/3x sub-harmonic reinforcement).
   * Writes into `res` (reused object). `srUsed` is the sample rate of `buf`.
   */
  _detectBuffer(buf, offset, W, minLag, maxLag, srUsed, nsdf, res) {
    res.valid = false;
    res.freq = 0;
    res.clarity = 0;

    const prefix = this.prefix;
    const maxArrayLag = nsdf.length - 3;

    // Prefix sums of squares: m(tau) = sum_{j=0}^{W-1-tau} x[j]^2 + sum_{j=tau}^{W-1} x[j]^2
    let total = 0;
    prefix[0] = 0;
    for (let i = 0; i < W; i++) {
      const v = buf[offset + i];
      total += v * v;
      prefix[i + 1] = total;
    }
    if (total < 1e-7) return; // silence / only numeric dust

    let lagMax = maxLag;
    if (lagMax > W - 2) lagMax = W - 2;
    if (lagMax > maxArrayLag) lagMax = maxArrayLag;
    if (lagMax < minLag) return;

    // Start at tauStart = minLag/4 so we always cross into the initial negative
    // region (tau < T/2, near T/4) even for the highest 1200 Hz notes. This lets
    // us ignore the initial positive lobe around tau = 0, whose falling slope can
    // otherwise produce false clarity ~0.95 peaks on breathy/noisy vocals.
    const tauStart = Math.max(1, Math.floor(minLag * 0.25));
    const tauEnd = Math.min(lagMax + 1, W - 2);

    for (let tau = tauStart; tau <= tauEnd; tau++) {
      const n = W - tau;
      let ac = 0;
      let a = offset;
      let b = offset + tau;
      const aEnd8 = offset + n - 7;
      for (; a < aEnd8; a += 8, b += 8) {
        ac +=
          buf[a] * buf[b] +
          buf[a + 1] * buf[b + 1] +
          buf[a + 2] * buf[b + 2] +
          buf[a + 3] * buf[b + 3] +
          buf[a + 4] * buf[b + 4] +
          buf[a + 5] * buf[b + 5] +
          buf[a + 6] * buf[b + 6] +
          buf[a + 7] * buf[b + 7];
      }
      const aEnd = offset + n;
      for (; a < aEnd; a++, b++) {
        ac += buf[a] * buf[b];
      }
      const m = prefix[n] + (total - prefix[tau]);
      nsdf[tau] = m > 1e-12 ? (2 * ac) / m : 0;
    }

    // McLeod key maxima: strictly one maximum per positive zero-crossing region,
    // after the initial tau -> 0 positive lobe. Taking the highest peak of each
    // positive lobe prevents noise/formant ripples from flooding the peak list.
    const keyLags = this.keyLags;
    const keyVals = this.keyVals;
    let count = 0;
    let highest = -1;
    let leftInitialLobe = false;
    let runLag = -1;
    let runVal = -1;

    for (let tau = tauStart; tau <= tauEnd; tau++) {
      const v = nsdf[tau];
      if (v > 0) {
        if (!leftInitialLobe) continue;
        if (runLag < 0) {
          runLag = tau;
          runVal = v;
        } else if (v > runVal) {
          runLag = tau;
          runVal = v;
        }
      } else {
        leftInitialLobe = true;
        if (runLag >= minLag && runLag <= lagMax && runVal > 0) {
          if (count < MAX_KEY_MAXIMA) {
            keyLags[count] = runLag;
            keyVals[count] = runVal;
            count++;
            if (runVal > highest) highest = runVal;
          }
        }
        runLag = -1;
        runVal = -1;
      }
    }
    if (runLag >= minLag && runLag <= lagMax && runVal > 0) {
      if (count < MAX_KEY_MAXIMA) {
        keyLags[count] = runLag;
        keyVals[count] = runVal;
        count++;
        if (runVal > highest) highest = runVal;
      }
    }

    if (count === 0 || highest < CLARITY_DETECT_FLOOR) return;

    // McLeod pick: the first key maximum close to the global maximum (shortest lag).
    const cutoff = highest * MPM_CUTOFF;
    let chosen = count - 1;
    for (let i = 0; i < count; i++) {
      if (keyVals[i] >= cutoff) {
        chosen = i;
        break;
      }
    }

    // Sub-harmonic reinforcement: if a peak at ~2x or ~3x the chosen lag is
    // clearly stronger, the shorter peak was a strong-harmonic artifact.
    const chosenLagBase = keyLags[chosen];
    const chosenValBase = keyVals[chosen];
    let bestSub = -1;
    let bestSubVal = chosenValBase + SUBHARMONIC_MARGIN;
    for (let i = chosen + 1; i < count; i++) {
      const ratio = keyLags[i] / chosenLagBase;
      const isDouble = ratio > OCTAVE_RATIO_LO && ratio < OCTAVE_RATIO_HI;
      const isTriple = ratio > 2.75 && ratio < 3.35;
      if ((isDouble || isTriple) && keyVals[i] > bestSubVal) {
        bestSub = i;
        bestSubVal = keyVals[i];
      }
    }
    if (bestSub >= 0) chosen = bestSub;

    const p = keyLags[chosen];
    const y1 = keyVals[chosen];

    // Parabolic interpolation around the peak for sub-sample period accuracy.
    let shift = 0;
    if (p - 1 >= tauStart && p + 1 <= tauEnd) {
      const y0 = nsdf[p - 1];
      const y2 = nsdf[p + 1];
      const denom = y0 - 2 * y1 + y2;
      if (Math.abs(denom) > 1e-9) {
        shift = (0.5 * (y0 - y2)) / denom;
        if (shift > 0.5) shift = 0.5;
        else if (shift < -0.5) shift = -0.5;
      }
    }
    const period = p + shift;
    if (period <= 0) return;

    const freq = srUsed / period;
    if (!(freq >= MIN_PLAUSIBLE_HZ && freq <= MAX_FAST_HZ + 50)) return;

    res.valid = true;
    res.freq = freq;
    res.clarity = y1;
  }

  /** Single full-rate NSDF value at lag tau over buf[offset .. offset+W-1]. */
  _nsdfAt(buf, offset, W, tau, prefix, total) {
    const n = W - tau;
    let ac = 0;
    let a = offset;
    let b = offset + tau;
    const aEnd8 = offset + n - 7;
    for (; a < aEnd8; a += 8, b += 8) {
      ac +=
        buf[a] * buf[b] +
        buf[a + 1] * buf[b + 1] +
        buf[a + 2] * buf[b + 2] +
        buf[a + 3] * buf[b + 3] +
        buf[a + 4] * buf[b + 4] +
        buf[a + 5] * buf[b + 5] +
        buf[a + 6] * buf[b + 6] +
        buf[a + 7] * buf[b + 7];
    }
    const aEnd = offset + n;
    for (; a < aEnd; a++, b++) {
      ac += buf[a] * buf[b];
    }
    const m = prefix[n] + (total - prefix[tau]);
    return m > 1e-12 ? (2 * ac) / m : 0;
  }

  /**
   * Refines a coarse period estimate at full sample rate over a small radius
   * around the predicted lag (scaled by the decimation factor so a sub-sample
   * coarse error is always covered). Gives sub-cent precision down to 80 Hz.
   */
  _refineFullRate(buf, offset, W, coarseFreq, res, decim = 1) {
    res.valid = false;
    res.freq = 0;
    res.clarity = 0;

    if (!(coarseFreq > 0) || !Number.isFinite(coarseFreq)) return;
    const sr = this.sr;
    const coarsePeriod = sr / coarseFreq;
    const center = Math.round(coarsePeriod);
    if (!(center > 2) || center >= W - 2) return;

    const prefix = this.prefix;
    let total = 0;
    prefix[0] = 0;
    for (let i = 0; i < W; i++) {
      const v = buf[offset + i];
      total += v * v;
      prefix[i + 1] = total;
    }
    if (total < 1e-7) return;

    const radius = Math.max(REFINE_RADIUS, decim + 2);
    const lagLo = Math.max(2, center - radius - 1);
    const lagHi = Math.min(W - 3, center + radius + 1);
    if (lagHi < lagLo) return;

    const vals = this.nsdfRefine;
    const base = lagLo;
    const count = lagHi - lagLo + 1;
    for (let k = 0; k < count; k++) {
      vals[k] = this._nsdfAt(buf, offset, W, base + k, prefix, total);
    }

    const searchLo = Math.max(lagLo, center - radius);
    const searchHi = Math.min(lagHi, center + radius);
    let bestLag = searchLo;
    let bestVal = vals[searchLo - base];
    for (let tau = searchLo + 1; tau <= searchHi; tau++) {
      const v = vals[tau - base];
      if (v > bestVal) {
        bestVal = v;
        bestLag = tau;
      }
    }
    if (bestVal < CLARITY_DETECT_FLOOR) return;

    let shift = 0;
    if (bestLag - 1 >= lagLo && bestLag + 1 <= lagHi) {
      const y0 = vals[bestLag - 1 - base];
      const y1 = vals[bestLag - base];
      const y2 = vals[bestLag + 1 - base];
      const denom = y0 - 2 * y1 + y2;
      if (Math.abs(denom) > 1e-9) {
        shift = (0.5 * (y0 - y2)) / denom;
        if (shift > 0.5) shift = 0.5;
        else if (shift < -0.5) shift = -0.5;
      }
    }
    const period = bestLag + shift;
    if (!(period > 0)) return;
    const freq = sr / period;
    if (!(freq >= MIN_PLAUSIBLE_HZ && freq <= MAX_FAST_HZ + 50)) return;

    res.valid = true;
    res.freq = freq;
    res.clarity = bestVal;
  }

  /** Anti-aliased block-average decimation (boxcar) into dst. */
  _decimate(src, srcOffset, length, decim, dst) {
    if (decim <= 1) {
      for (let i = 0; i < length; i++) dst[i] = src[srcOffset + i];
      return length;
    }
    if (decim === 2) {
      const outLen = length >> 1;
      for (let j = 0, b = srcOffset; j < outLen; j++, b += 2) {
        dst[j] = (src[b] + src[b + 1]) * 0.5;
      }
      return outLen;
    }
    if (decim === 4) {
      const outLen = length >> 2;
      for (let j = 0, b = srcOffset; j < outLen; j++, b += 4) {
        dst[j] = (src[b] + src[b + 1] + src[b + 2] + src[b + 3]) * 0.25;
      }
      return outLen;
    }
    const outLen = Math.floor(length / decim);
    const inv = 1 / decim;
    for (let j = 0; j < outLen; j++) {
      const b = srcOffset + j * decim;
      let sum = 0;
      for (let k = 0; k < decim; k++) sum += src[b + k];
      dst[j] = sum * inv;
    }
    return outLen;
  }

  _isOctaveApart(a, b) {
    if (b <= 0 || a <= 0) return false;
    const r = a / b;
    return (
      (r > OCTAVE_RATIO_LO && r < OCTAVE_RATIO_HI) ||
      (r > 1 / OCTAVE_RATIO_HI && r < 1 / OCTAVE_RATIO_LO)
    );
  }

  /**
   * 3-frame median smoother + voicing/octave-jump hysteresis.
   * Returns the smoothed frequency (0 when unvoiced) and updates this.voiced / this.clarity.
   */
  _acceptCandidate(valid, freq, clarity) {
    if (valid) {
      const minClarity = this.voiced ? CLARITY_STAY : CLARITY_ENTER;
      if (!(clarity >= minClarity) || !(freq > 0) || !Number.isFinite(freq)) {
        valid = false;
        freq = 0;
        clarity = 0;
      }
    } else {
      clarity = 0;
    }

    const ring = this.trackRing;
    let accepted = valid ? freq : 0;

    if (accepted > 0 && this.lastVoicedFreq > 0 && this._isOctaveApart(accepted, this.lastVoicedFreq)) {
      // Suspected octave error: only follow it after it persists for a few frames.
      const sameAsPending =
        this.octCandidate > 0 && Math.abs(accepted - this.octCandidate) / this.octCandidate < 0.06;
      this.octCount = sameAsPending ? this.octCount + 1 : 1;
      this.octCandidate = accepted;
      if (this.octCount < OCTAVE_CONFIRM_FRAMES) {
        accepted = this.lastVoicedFreq;
      } else {
        // Confirmed real octave jump: flush the median window so the new note lands immediately.
        this.octCandidate = 0;
        this.octCount = 0;
        ring[0] = accepted;
        ring[1] = accepted;
        ring[2] = accepted;
        this.trackWrite = 0;
        this.voiced = true;
        this.lastVoicedFreq = accepted;
        this.clarity = clarity;
        return accepted;
      }
    } else if (accepted > 0) {
      this.octCandidate = 0;
      this.octCount = 0;
    }

    ring[this.trackWrite] = accepted;
    this.trackWrite++;
    if (this.trackWrite >= 3) this.trackWrite = 0;

    const a0 = ring[0];
    const a1 = ring[1];
    const a2 = ring[2];
    let nonzero = 0;
    if (a0 > 0) nonzero++;
    if (a1 > 0) nonzero++;
    if (a2 > 0) nonzero++;

    if (nonzero >= 2) {
      // Median of 3 (zeros sort below any positive pitch, so a single dropout holds the older pitch).
      let x = a0;
      let y = a1;
      let z = a2;
      let t;
      if (x > y) {
        t = x;
        x = y;
        y = t;
      }
      if (y > z) {
        t = y;
        y = z;
        z = t;
      }
      if (x > y) {
        t = x;
        x = y;
        y = t;
      }
      const median = y;
      this.voiced = true;
      this.lastVoicedFreq = median;
      this.clarity = valid ? clarity : this.clarity * 0.8;
      return median;
    }

    this.voiced = false;
    this.lastVoicedFreq = 0;
    this.clarity = 0;
    this.octCandidate = 0;
    this.octCount = 0;
    return 0;
  }

  /** Snap a fractional MIDI note to the nearest allowed scale note with boundary hysteresis. */
  _snap(midiFloat) {
    const key = this.keyRoot;
    const intervals = this.scaleIntervals;
    const n = this.scaleLen;
    const baseOctave = Math.floor((midiFloat - key) / 12);
    let bestMidi = Math.round(midiFloat);
    let bestDist = Infinity;

    for (let oct = baseOctave - 1; oct <= baseOctave + 1; oct++) {
      for (let k = 0; k < n; k++) {
        const candidate = oct * 12 + key + intervals[k];
        const dist = Math.abs(midiFloat - candidate);
        if (dist < bestDist) {
          bestDist = dist;
          bestMidi = candidate;
        }
      }
    }

    let chosen = bestMidi;
    if (this.hasLockedTarget) {
      const locked = this.lockedTargetMidi;
      const distLocked = Math.abs(midiFloat - locked);
      if (bestMidi === locked) {
        chosen = locked;
        this.noteSwitchPending = 0;
        this.noteSwitchCandidate = 0;
      } else if (distLocked <= bestDist + 2 * NOTE_HYSTERESIS_SEMITONES) {
        // Inside the hysteresis zone: keep the locked note.
        chosen = locked;
        this.noteSwitchPending = 0;
        this.noteSwitchCandidate = 0;
      } else if (
        distLocked < bestDist + 0.55 &&
        Math.abs(bestMidi - locked) <= 2
      ) {
        // Gray zone (~65-78 cents past the locked note, typical wide-vibrato
        // peak) for an adjacent scale step: require 2 consecutive hops.
        if (this.noteSwitchCandidate === bestMidi) this.noteSwitchPending++;
        else {
          this.noteSwitchCandidate = bestMidi;
          this.noteSwitchPending = 1;
        }
        if (this.noteSwitchPending >= 2) {
          chosen = bestMidi;
          this.noteSwitchPending = 0;
          this.noteSwitchCandidate = 0;
        } else {
          chosen = locked;
        }
      } else {
        // Decisive move past the gray zone (or larger leap): switch on hop 1.
        chosen = bestMidi;
        this.noteSwitchPending = 0;
        this.noteSwitchCandidate = 0;
      }
    } else {
      this.noteSwitchPending = 0;
      this.noteSwitchCandidate = 0;
    }

    this.lockedTargetMidi = chosen;
    this.hasLockedTarget = true;
    this.targetMidi = chosen;
    this.centsError = (midiFloat - chosen) * 100;
    this.targetHz = 440 * Math.pow(2, (chosen - 69) / 12);
  }

  _resetPitchState() {
    const ring = this.trackRing;
    ring[0] = 0;
    ring[1] = 0;
    ring[2] = 0;
    this.trackWrite = 0;
    this.octCandidate = 0;
    this.octCount = 0;
    this.lastVoicedFreq = 0;
    this.lastLowValid = false;
    this.lastLowFreq = 0;
    this.lastLowClarity = 0;
    this.voiced = false;
    this.clarity = 0;
    this.detectedHz = 0;
    this.detectedMidi = 0;
    this.targetMidi = 0;
    this.targetHz = 0;
    this.centsError = 0;
    this.hasLockedTarget = false;
    this.lockedTargetMidi = 0;
    this.centerMidi = 0;
    this.centerValid = false;
    this.lastTargetMidi = 0;
    this.smoothPeriod = 0;
    this.hangoverRemain = 0;
    this.hangoverHolding = false;
    this.heldWantRatio = 1;
    this.noteSwitchPending = 0;
    this.noteSwitchCandidate = 0;
  }

  /** Compute the pitch-synchronous shifter window and request a swap if it has drifted. */
  _updateDesiredWindow() {
    const target = this.targetWindowSamples;
    const period = this.smoothPeriod;
    let desired;

    if (period > 0 && Number.isFinite(period)) {
      let m = Math.round(target / (2 * period));
      if (m < 1) m = 1;
      let W = 2 * m * period;
      if (W > this.maxWindow) {
        m = Math.floor(this.maxWindow / (2 * period));
        if (m < 1) m = 1;
        W = 2 * m * period;
        if (W > this.maxWindow) W = this.maxWindow;
      }
      desired = W;

      const sep = this.windowSize * 0.5;
      const mNear = Math.max(1, Math.round(sep / period));
      const phaseErr = Math.abs(sep - mNear * period) / period;
      const relDiff = Math.abs(desired - this.windowSize) / this.windowSize;
      if (phaseErr > PHASE_ERR_SWAP_THRESHOLD || relDiff > WINDOW_REL_SWAP_THRESHOLD) {
        this.pendingWindow = desired;
      }
    } else {
      desired = target;
      if (Math.abs(desired - this.windowSize) > 0.5) this.pendingWindow = desired;
    }
  }

  _sanitizeWindow(W) {
    if (!(W > 8) || !Number.isFinite(W)) W = this.targetWindowSamples;
    let maxAllowed = this.maxWindow;
    const centerCap = 2 * (this.centerDelay - D_MIN);
    if (maxAllowed > centerCap) maxAllowed = centerCap;
    if (W > maxAllowed) W = maxAllowed;
    if (W < 8) W = 8;
    return W;
  }

  /** Begin a phase-aligned crossfade from the current shifter window to a new one. */
  _startWindowSwap(requested) {
    let W = this._sanitizeWindow(requested);
    const base2 = this.centerDelay - W * 0.5;
    if (base2 < D_MIN) {
      W = 2 * (this.centerDelay - D_MIN);
      if (W < 8) W = 8;
    }
    const newBase = this.centerDelay - W * 0.5;

    // Align the new shifter's waveform phase with the dominant current tap so
    // the crossfade stays phase-coherent (no click, no comb dip).
    // g1 = sin^2(pi * phase), g2 = cos^2(pi * phase): tap 1 is dominant for
    // 0.25 <= phase < 0.75, tap 2 (phase +/- 0.5) is dominant elsewhere.
    const period = this.smoothPeriod;
    let newPhase = 0;
    if (period > 1 && Number.isFinite(period)) {
      let refPhase;
      if (this.phase >= 0.25 && this.phase < 0.75) {
        refPhase = this.phase;
      } else {
        refPhase = this.phase + 0.5;
        if (refPhase >= 1) refPhase -= 1;
      }
      const refDelay = this.baseDelay + refPhase * this.windowSize;
      // Center the new shifter's dominant tap 1 near swapPhase = 0.5 so it is
      // phase-aligned with the dominant current tap and has maximum timing
      // headroom in both directions during the 12 ms crossfade.
      const r = refDelay - (newBase + 0.5 * W);
      let rem = r - Math.round(r / period) * period; // wrapped to [-period/2, +period/2]
      newPhase = 0.5 + rem / W;
      if (newPhase >= 1 || newPhase < 0) newPhase -= Math.floor(newPhase);
    }

    this.swapActive = true;
    this.swapPos = 0;
    this.swapWindow = W;
    this.swapBase = newBase;
    this.swapPhase = newPhase;
    this.pendingWindow = 0;
  }

  /** One pitch-detection hop: dual-window MPM + candidate fusion + smoothing + snapping. */
  _runPitchHop() {
    const sr = this.sr;
    const hop = this.hopCount;
    this.hopCount = hop + 1;

    // Extract the most recent lowWindow samples from the circular analysis buffer
    // into a linear scratch frame (once per hop, not per quantum).
    const analysis = this.analysis;
    const analysisMask = this.analysisMask;
    const lowWindow = this.lowWindow;
    const frame = this.frame;
    const start = (this.analysisWrite - lowWindow + this.analysisSize) & analysisMask;
    const first = Math.min(lowWindow, this.analysisSize - start);
    for (let i = 0; i < first; i++) frame[i] = analysis[start + i];
    for (let i = first; i < lowWindow; i++) frame[i] = analysis[i - first];

    const fast = this.fastRes;
    const low = this.lowRes;
    const cand = this.candRes;
    cand.valid = false;
    cand.freq = 0;
    cand.clarity = 0;

    // Fast window: most recent ~21 ms, covering ~120 Hz .. 1200 Hz.
    const fastOffset = lowWindow - this.fastWindow;
    if (this.decimFast === 1) {
      this._detectBuffer(
        frame,
        fastOffset,
        this.fastWindow,
        this.fastMinLag,
        this.fastMaxLag,
        sr,
        this.nsdfFast,
        fast,
      );
    } else {
      const fastW = this._decimate(
        frame,
        fastOffset,
        this.fastWindow,
        this.decimFast,
        this.fastDecim,
      );
      this._detectBuffer(
        this.fastDecim,
        0,
        fastW,
        this.fastMinLag,
        this.fastMaxLag,
        sr / this.decimFast,
        this.nsdfFast,
        fast,
      );
      if (fast.valid) {
        const coarseFreq = fast.freq;
        this._refineFullRate(frame, fastOffset, this.fastWindow, coarseFreq, fast, this.decimFast);
      }
    }

    // Low window: full ~43 ms history, coarse decimated scan + full-rate refine,
    // covering 70 .. 160 Hz. Runs whenever the fast result could be a harmonic
    // of a low fundamental (<= 500 Hz) or when the fast window fails.
    let lowComputed = false;
    const needLow = !fast.valid || fast.freq <= LOW_CHECK_MAX_HZ;
    if (needLow) {
      const lowW = this._decimate(frame, 0, lowWindow, this.decimLow, this.lowDecim);
      this._detectBuffer(
        this.lowDecim,
        0,
        lowW,
        this.lowMinLag,
        this.lowMaxLag,
        sr / this.decimLow,
        this.nsdfLow,
        low,
      );
      if (low.valid) {
        const coarseFreq = low.freq;
        this._refineFullRate(frame, 0, lowWindow, coarseFreq, low, this.decimLow);
      }
      this.lastLowValid = low.valid;
      this.lastLowFreq = low.freq;
      this.lastLowClarity = low.clarity;
      lowComputed = true;
    }

    if (lowComputed) {
      if (low.valid && fast.valid) {
        const ratio = fast.freq / low.freq;
        if (ratio >= 0.80 && ratio <= 1.25) {
          // Same fundamental: the longer low window gives the cleaner estimate.
          if (low.clarity >= fast.clarity - 0.10) {
            cand.valid = true;
            cand.freq = low.freq;
            cand.clarity = low.clarity;
          } else {
            cand.valid = true;
            cand.freq = fast.freq;
            cand.clarity = fast.clarity;
          }
        } else if (ratio >= 1.75 && ratio <= 3.40) {
          // Fast may be a 2nd/3rd harmonic artifact of the low fundamental.
          // Only demote fast when the low peak is genuinely more periodic.
          // Guard against false subharmonic locks on sustained noisy/breathy
          // notes: when fast still matches the note we are already tracking
          // and the low window merely has a noise-averaging clarity edge,
          // keep the tracked fundamental instead of dropping an octave.
          const fastMatchesTracked =
            this.voiced &&
            this.lastVoicedFreq > 0 &&
            Math.abs(fast.freq - this.lastVoicedFreq) / this.lastVoicedFreq < 0.06 &&
            low.clarity < fast.clarity + 0.20;
          if (!fastMatchesTracked && low.clarity >= fast.clarity + SUBHARMONIC_MARGIN - 0.005) {
            cand.valid = true;
            cand.freq = low.freq;
            cand.clarity = low.clarity;
          } else {
            cand.valid = true;
            cand.freq = fast.freq;
            cand.clarity = fast.clarity;
          }
        } else if (low.clarity >= fast.clarity + 0.12 && low.freq < fast.freq) {
          cand.valid = true;
          cand.freq = low.freq;
          cand.clarity = low.clarity;
        } else {
          cand.valid = true;
          cand.freq = fast.freq;
          cand.clarity = fast.clarity;
        }
      } else if (low.valid) {
        cand.valid = true;
        cand.freq = low.freq;
        cand.clarity = low.clarity;
      } else if (fast.valid) {
        cand.valid = true;
        cand.freq = fast.freq;
        cand.clarity = fast.clarity;
      }
    } else if (fast.valid) {
      cand.valid = true;
      cand.freq = fast.freq;
      cand.clarity = fast.clarity;
    }

    const wasVoiced = this.voiced;
    const prevVoicedFreq = this.lastVoicedFreq;
    const prevClarity = this.clarity;
    const ring = this.trackRing;
    const prevRing0 = ring[0];
    const prevRing1 = ring[1];
    const prevRing2 = ring[2];
    const prevTrackWrite = this.trackWrite;
    const hopSec = this.hopSec;

    // On a noisy/breathy held note, a very low-clarity pitch estimate that jumps
    // wildly away from the established pitch is unreliable: do not feed it into
    // the voicing tracker (bounded by the hangover window). Normal vibrato and
    // moderate-clarity real-mic note changes are never blocked.
    let candidateOutlier = false;
    if (
      cand.valid &&
      wasVoiced &&
      this.voiced &&
      this.hasLockedTarget &&
      this.detectedMidi > 0 &&
      cand.clarity > 0 &&
      cand.clarity < CLARITY_CONFIDENT &&
      this.hangoverRemain > hopSec
    ) {
      const candidateMidi = 69 + 12 * Math.log2(cand.freq / 440);
      if (Math.abs(candidateMidi - this.detectedMidi) > 1.5) {
        candidateOutlier = true;
      }
    }

    const freq =
      cand.valid && !candidateOutlier
        ? this._acceptCandidate(true, cand.freq, cand.clarity)
        : this._acceptCandidate(false, 0, 0);

    let lowClarityOutlier = false;
    if (
      freq > 0 &&
      this.voiced &&
      wasVoiced &&
      this.hasLockedTarget &&
      this.detectedMidi > 0 &&
      this.clarity > 0 &&
      this.clarity < CLARITY_CONFIDENT &&
      this.hangoverRemain > hopSec
    ) {
      const candidateMidi = 69 + 12 * Math.log2(freq / 440);
      if (Math.abs(candidateMidi - this.detectedMidi) > 1.5) {
        lowClarityOutlier = true;
      }
    }

    if (freq > 0 && this.voiced && lowClarityOutlier) {
      this.hangoverRemain -= hopSec;
      this.hangoverHolding = true;
      this.lastVoicedFreq = prevVoicedFreq;
      this.clarity = prevClarity;
      ring[0] = prevRing0;
      ring[1] = prevRing1;
      ring[2] = prevRing2;
      this.trackWrite = prevTrackWrite;
    } else if (freq > 0 && this.voiced) {
      const midi = 69 + 12 * Math.log2(freq / 440);
      this._snap(midi);
      this.detectedHz = freq;
      this.detectedMidi = midi;
      this.hangoverRemain = VOICING_HANGOVER_SEC;
      this.hangoverHolding = false;

      if (!this.centerValid || this.targetMidi !== this.lastTargetMidi) {
        // New note (or first voiced frame): start the slow center on this note.
        this.centerMidi = midi;
        this.centerValid = true;
        this.smoothPeriod = sr / freq;
      } else {
        this.centerMidi += (midi - this.centerMidi) * this.centerAlpha;
        // Tighter period tracking (~30 ms) keeps the shifter window phase-locked
        // through fast glides, melismas and vibrato.
        const instPeriod = sr / freq;
        this.smoothPeriod += (instPeriod - this.smoothPeriod) * this.periodAlpha;
      }
      this.lastTargetMidi = this.targetMidi;
      this._updateDesiredWindow();
    } else if (
      wasVoiced &&
      this.gateOpen &&
      this.sibEnv < 0.35 &&
      this.hangoverRemain > 0 &&
      this.hasLockedTarget
    ) {
      // Voicing hangover / pitch hold: real-mic clarity dips on note tails,
      // breathy vowels and formant transitions should not release the note.
      this.hangoverRemain -= hopSec;
      if (this.hangoverRemain > 0) {
        this.voiced = true;
        this.hangoverHolding = true;
        this.lastVoicedFreq = prevVoicedFreq;
        this.clarity = prevClarity;
        // Hold targetMidi/targetHz/detectedMidi/detectedHz/centsError and
        // lastTargetMidi/center/smoothPeriod unchanged.
      } else {
        this.hangoverRemain = 0;
        this.hangoverHolding = false;
        this.detectedHz = 0;
        this.detectedMidi = 0;
        this.targetMidi = 0;
        this.targetHz = 0;
        this.centsError = 0;
        this.lastTargetMidi = 0;
        this.centerValid = false;
        this.smoothPeriod = 0;
      }
    } else {
      this.hangoverRemain = 0;
      this.hangoverHolding = false;
      this.detectedHz = 0;
      this.detectedMidi = 0;
      this.targetMidi = 0;
      this.targetHz = 0;
      this.centsError = 0;
      this.lastTargetMidi = 0;
      this.centerValid = false;
      this.smoothPeriod = 0;
    }
  }

  // -------------------------------------------------------------------------
  // Audio render callback
  // -------------------------------------------------------------------------

  process(inputs, outputs) {
    const inputChannels = inputs[0];
    const outputChannels = outputs[0];
    const input = inputChannels && inputChannels.length > 0 ? inputChannels[0] : null;
    const inChunk = input || this.silence;
    const inLen = inChunk.length;
    const outChannelCount = outputChannels ? outputChannels.length : 0;
    const n = QUANTUM;

    // ---- 1. Detection scratch history + RMS + sibilance statistics ----
    const analysis = this.analysis;
    const analysisMask = this.analysisMask;
    const analysisSize = this.analysisSize;
    let analysisWrite = this.analysisWrite;

    let detectEnergy = 0;
    let hfEnergy = 0;
    let crossings = 0;
    let prevSample = this.lastInputSample;
    let dcX1 = this.dcX1;
    let dcY1 = this.dcY1;
    let detectLp = this.detectLp;
    let hfLp = this.hfLp;
    const dcR = this.dcR;
    const detAlpha = this.detectLpAlpha;
    const hfAlpha = this.hfLpAlpha;

    for (let i = 0; i < n; i++) {
      const rawX = i < inLen ? inChunk[i] : 0;
      // Fast finite guard: NaN/Infinity would otherwise poison delay/filter state.
      const x = rawX - rawX === 0 ? rawX : 0;

      // DC blocker + gentle low-pass on the detection copy (not the audio path).
      const dcy = x - dcX1 + dcR * dcY1;
      dcX1 = x;
      dcY1 = dcy;

      // Zero-crossing and energy stats on the DC-blocked signal so a DC offset
      // cannot mask or fake sibilance.
      if ((dcy >= 0 && prevSample < 0) || (dcy < 0 && prevSample >= 0)) crossings++;
      prevSample = dcy;

      const dcy2 = dcy * dcy;
      detectEnergy += dcy2;

      detectLp += detAlpha * (dcy - detectLp);
      analysis[analysisWrite] = detectLp;
      analysisWrite = (analysisWrite + 1) & analysisMask;

      // High-passed energy (relative to DC-blocked copy) for sibilance detection.
      hfLp += hfAlpha * (dcy - hfLp);
      const hf = dcy - hfLp;
      hfEnergy += hf * hf;
    }
    // Flush filter state into zero before it can decay into denormals.
    if (detectLp < 1e-15 && detectLp > -1e-15) detectLp = 0;
    if (hfLp < 1e-15 && hfLp > -1e-15) hfLp = 0;
    if (dcY1 < 1e-15 && dcY1 > -1e-15) dcY1 = 0;
    if (dcX1 < 1e-15 && dcX1 > -1e-15) dcX1 = 0;
    if (prevSample < 1e-15 && prevSample > -1e-15) prevSample = 0;

    this.analysisWrite = analysisWrite;
    this.lastInputSample = prevSample;
    this.dcX1 = dcX1;
    this.dcY1 = dcY1;
    this.detectLp = detectLp;
    this.hfLp = hfLp;

    // DC-blocked RMS drives both the noise gate and telemetry so a DC offset
    // cannot keep the gate permanently open during silence.
    const rms = Math.sqrt(detectEnergy / n);
    this.rms = rms;

    // Smooth sibilance / unvoiced-consonant ducking envelope (DC-immune).
    let sibMetric = 0;
    if (detectEnergy > 1e-8) {
      const zcrHz = (crossings * this.sr) / (2 * n);
      const hfRatio = hfEnergy / detectEnergy;
      if (zcrHz >= 1900) {
        let zs = (zcrHz - 1700) / 2500;
        if (zs < 0) zs = 0;
        else if (zs > 1) zs = 1;
        // Real "s"/"sh"/"t"/"k" noise sits at hfRatio ~0.35-0.50 while voiced
        // vowels sit near ~0.01, so saturate the high-frequency cue by ~0.36.
        let hs = (hfRatio - 0.20) / 0.16;
        if (hs < 0) hs = 0;
        else if (hs > 1) hs = 1;
        sibMetric = zs * hs;
        // Protect held airy/breathy voiced notes from false sibilance ducking,
        // but let very high-ZCR consonants duck fully regardless.
        if (this.voiced && this.clarity > 0.45 && zcrHz < 3400) {
          const protect = clampValue((this.clarity - 0.42) / 0.25, 0, 1);
          const notExtremeNoise = clampValue((3400 - zcrHz) / 1000, 0, 1);
          sibMetric *= 1 - 0.90 * protect * notExtremeNoise;
        }
      }
    }
    let sibEnv = this.sibEnv;
    if (sibMetric > sibEnv) sibEnv += (sibMetric - sibEnv) * this.sibAttackCoeff;
    else sibEnv += (sibMetric - sibEnv) * this.sibReleaseCoeff;
    if (sibEnv < 0.001) sibEnv = 0;
    this.sibEnv = sibEnv;

    // ---- 2. Noise gate with hysteresis ----
    const levelDb = 20 * Math.log10(rms > RMS_FLOOR ? rms : RMS_FLOOR);
    this.levelDbSmooth += (levelDb - this.levelDbSmooth) * this.levelSmoothCoeff;
    if (this.gateOpen) {
      if (this.levelDbSmooth < this.gateCloseDb) this.gateOpen = false;
    } else if (this.levelDbSmooth > this.gateOpenDb) {
      this.gateOpen = true;
    }

    // Clear any pitch hold immediately on gate close or strong sibilance.
    if (!this.gateOpen || sibEnv >= 0.45) {
      this.hangoverRemain = 0;
      this.hangoverHolding = false;
    }

    // ---- 3. Pitch detection schedule ----
    this.quantumCount++;
    if (this.quantumCount >= this.hopQuanta) {
      this.quantumCount = 0;
      if (this.gateOpen) this._runPitchHop();
      else this._resetPitchState();
    }

    // ---- 4. Retune the pitch-synchronous shifter window (crossfaded) ----
    if (this.pendingWindow !== 0 && !this.swapActive && this.wetMix < 0.001) {
      const w = this._sanitizeWindow(this.pendingWindow);
      this.windowSize = w;
      this.baseDelay = this.centerDelay - w * 0.5;
      if (this.baseDelay < D_MIN) this.baseDelay = D_MIN;
      this.phase = 0;
      this.pendingWindow = 0;
    }
    if (this.pendingWindow !== 0 && !this.swapActive) {
      this._startWindowSwap(this.pendingWindow);
    }

    // ---- 5. Desired pitch-shift ratio and wet/dry mix for this quantum ----
    const voiced = this.voiced && this.gateOpen;
    const active = voiced && this.autotuneEnabled;

    let wantRatio = 1;
    if (active) {
      if (this.hangoverHolding) {
        // Pitch hold: keep the last valid correction ratio steady.
        wantRatio = this.heldWantRatio;
      } else {
        const fastError = this.targetMidi - this.detectedMidi;
        const slowError =
          this.targetMidi - (this.centerValid ? this.centerMidi : this.detectedMidi);
        const h = this.humanize;
        const errMidi = this.effectiveStrength * ((1 - h) * fastError + h * slowError);
        const r = Math.pow(2, errMidi / 12);
        wantRatio = r < 0.5 ? 0.5 : r > 2 ? 2 : r;
        this.heldWantRatio = wantRatio;
      }
    }
    const shiftMag = wantRatio >= 1 ? wantRatio - 1 : 1 - wantRatio;
    const ratioCoeff = active ? this.ratioCoeff : this.releaseCoeff;

    // ---- 6. Per-sample DSP: gate/ratio/wet smoothing, cubic dual-tap shifter ----
    const ring = this.ring;
    const ringSize = this.ringSize;
    const ringMask = this.ringMask;
    const gateTarget = this.gateOpen ? 1 : 0;
    const gateCoeff = gateTarget > 0 ? this.gateAttackCoeff : this.gateReleaseCoeff;
    const wetAttackCoeff = this.wetAttackCoeff;
    const wetReleaseCoeff = this.wetReleaseCoeff;
    const wetDuckCoeff = this.wetDuckCoeff;
    const corrFastCoeff = this.corrFastCoeff;
    const corrSlowCoeff = this.corrSlowCoeff;
    const sibDuck = 1 - sibEnv;

    let writeIdx = this.writeIdx;
    let phase = this.phase;
    let windowSize = this.windowSize;
    let invWindow = 1 / windowSize;
    let baseDelay = this.baseDelay;
    let wet = this.wetMix;
    let wetEngaged = this.wetEngaged;
    let ratio = this.smoothRatio;
    let gateEnv = this.gateEnv;
    let corrEnv = this.corrEnv;

    let swapActive = this.swapActive;
    let swapPos = this.swapPos;
    let swapWindow = this.swapWindow;
    let invSwapWindow = swapActive ? 1 / swapWindow : 0;
    let swapBase = this.swapBase;
    let swapPhase = this.swapPhase;
    const swapStep = this.swapStep;
    const monoOut = outChannelCount === 1 ? outputChannels[0] : null;
    const monoOutLen = monoOut ? monoOut.length : 0;

    for (let i = 0; i < n; i++) {
      const rawX = i < inLen ? inChunk[i] : 0;
      const x = rawX - rawX === 0 ? rawX : 0;
      ring[writeIdx] = x;

      // Gate envelope (fast attack, slow release)
      gateEnv += (gateTarget - gateEnv) * gateCoeff;

      // Exponentially smoothed pitch ratio, clamped to [0.5, 2.0]
      ratio += (wantRatio - ratio) * ratioCoeff;
      if (ratio < 0.5) ratio = 0.5;
      else if (ratio > 2) ratio = 2;

      // Peak-hold correction envelope (quick attack, slow release) so vibrato
      // keeps the wet path engaged while a truly in-tune note fades to dry.
      if (shiftMag > corrEnv) corrEnv += (shiftMag - corrEnv) * corrFastCoeff;
      else corrEnv += (shiftMag - corrEnv) * corrSlowCoeff;

      // Wet engagement is latched for the entire held voiced note: engage
      // above ~3.5 cents of correction, stay 100% wet until the note ends
      // (no mid-note wet/dry toggling). Notes that start dead-on in tune
      // never engage and stay 100% transparent dry.
      if (active) {
        if (!wetEngaged && corrEnv > WET_ENGAGE_RATIO) wetEngaged = true;
      } else {
        wetEngaged = false;
      }
      const wetTarget = active && wetEngaged ? sibDuck : 0;
      let wetCoeff;
      if (wetTarget > wet) wetCoeff = wetAttackCoeff;
      else if (active && wetEngaged) wetCoeff = wetDuckCoeff; // sibilance duck
      else wetCoeff = wetReleaseCoeff; // smooth in-tune / bypass release
      wet += (wetTarget - wet) * wetCoeff;
      if (wet < 0.00002) wet = 0;
      else if (wet > 0.99998) wet = 1;

      let out;
      if (wet > 0) {
        // Dual pitch-synchronous taps separated by half the window (an integer
        // number of pitch periods), crossfaded with a Hann (sin^2/cos^2) window.
        const phi2 = phase < 0.5 ? phase + 0.5 : phase - 0.5;
        const idxF = phase * HANN_LUT_SIZE;
        const idx0 = idxF | 0;
        const h0 = HANN_LUT[idx0 & HANN_LUT_MASK];
        const g1 = h0 + (HANN_LUT[(idx0 + 1) & HANN_LUT_MASK] - h0) * (idxF - idx0);
        const g2 = 1 - g1;
        const d1 = baseDelay + phase * windowSize;
        const d2 = baseDelay + phi2 * windowSize;
        const s1 = cubicRead(ring, ringSize, ringMask, writeIdx, d1);
        const s2 = cubicRead(ring, ringSize, ringMask, writeIdx, d2);
        let shifted = s1 * g1 + s2 * g2;

        if (swapActive) {
          const sphi2 = swapPhase < 0.5 ? swapPhase + 0.5 : swapPhase - 0.5;
          const sidxF = swapPhase * HANN_LUT_SIZE;
          const sidx0 = sidxF | 0;
          const sh0 = HANN_LUT[sidx0 & HANN_LUT_MASK];
          const sg1 = sh0 + (HANN_LUT[(sidx0 + 1) & HANN_LUT_MASK] - sh0) * (sidxF - sidx0);
          const sg2 = 1 - sg1;
          const sd1 = swapBase + swapPhase * swapWindow;
          const sd2 = swapBase + sphi2 * swapWindow;
          const n1 = cubicRead(ring, ringSize, ringMask, writeIdx, sd1);
          const n2 = cubicRead(ring, ringSize, ringMask, writeIdx, sd2);
          const yNew = n1 * sg1 + n2 * sg2;
          let mix = swapPos;
          if (mix < 0) mix = 0;
          else if (mix > 1) mix = 1;
          const mixS = mix * mix * (3 - 2 * mix);
          shifted = shifted * (1 - mixS) + yNew * mixS;
        }

        out = (x + (shifted - x) * wet) * gateEnv;
      } else {
        out = x * gateEnv;
      }

      if (out !== out || out === Infinity || out === -Infinity) out = 0;
      if (monoOut) {
        if (i < monoOutLen) monoOut[i] = out;
      } else {
        for (let ch = 0; ch < outChannelCount; ch++) {
          const oc = outputChannels[ch];
          if (oc && i < oc.length) oc[i] = out;
        }
      }

      // Advance the read pointers (delay changes at 1 - ratio samples/sample).
      const oneMinusRatio = 1 - ratio;
      phase += oneMinusRatio * invWindow;
      if (phase >= 1 || phase < 0) phase -= Math.floor(phase);

      if (swapActive) {
        swapPhase += oneMinusRatio * invSwapWindow; // same ratio, new window width
        if (swapPhase >= 1 || swapPhase < 0) swapPhase -= Math.floor(swapPhase);
        swapPos += swapStep;
        if (swapPos >= 1) {
          windowSize = swapWindow;
          baseDelay = swapBase;
          phase = swapPhase;
          invWindow = invSwapWindow;
          swapActive = false;
        }
      }

      writeIdx = (writeIdx + 1) & ringMask;
    }

    // Flush smoothing envelopes into exact 0/1 states when negligible (denormals).
    if (gateEnv < 1e-12) gateEnv = 0;
    else if (1 - gateEnv < 1e-12) gateEnv = 1;
    if (corrEnv < 1e-12) corrEnv = 0;
    if (ratio > 1 && ratio - 1 < 1e-12) ratio = 1;
    else if (ratio < 1 && 1 - ratio < 1e-12) ratio = 1;

    this.writeIdx = writeIdx;
    this.phase = phase;
    this.windowSize = windowSize;
    this.baseDelay = baseDelay;
    this.wetMix = wet;
    this.wetEngaged = wetEngaged;
    this.smoothRatio = ratio;
    this.gateEnv = gateEnv;
    this.corrEnv = corrEnv;
    this.swapActive = swapActive;
    this.swapPos = swapPos;
    this.swapWindow = swapWindow;
    this.swapBase = swapBase;
    this.swapPhase = swapPhase;

    // ---- 7. Throttled telemetry (every ~15 ms) ----
    this.telemetryCounter++;
    if (this.telemetryCounter >= this.telemetryQuanta) {
      this.telemetryCounter = 0;
      this.port.postMessage({
        type: 'telemetry',
        timestamp: currentTime,
        detectedHz: voiced ? this.detectedHz : 0,
        targetHz: voiced ? this.targetHz : 0,
        detectedMidi: voiced ? this.detectedMidi : 0,
        targetMidi: voiced ? this.targetMidi : 0,
        centsError: voiced ? this.centsError : 0,
        clarity: voiced ? this.clarity : 0,
        rms: rms,
        voiced: voiced,
        gateOpen: this.gateOpen,
        pitchRatio: ratio,
      });
    }

    // Keep the processor alive for the lifetime of the node.
    return true;
  }
}

registerProcessor('autotune-processor', AutotuneProcessor);
