/* eslint-disable no-undef */
/**
 * VOXSTAGE — Real-Time Autotune AudioWorkletProcessor
 * ---------------------------------------------------
 * Plain ES module (no imports, no TypeScript). Runs on the audio render thread.
 *
 * Signal path inside the processor:
 *   input -> RMS / noise gate (hysteresis + smooth attack/release envelope)
 *         -> dual-window MPM (McLeod Pitch Method / NSDF) pitch tracker
 *         -> scale snapping (keyRoot + scaleIntervals)
 *         -> dual-tap Hann-windowed delay-line pitch shifter (wet)
 *         -> wet/dry crossfade x gate envelope -> output
 *
 * All Float32Array/Int32Array scratch buffers are allocated once in the
 * constructor. process() performs zero Array/Buffer allocations; the only
 * object created is the throttled telemetry message posted every 6 quanta.
 *
 * Config messages (main thread -> worklet):
 *   { type: 'config', params: {
 *       autotuneEnabled, keyRoot, scaleIntervals, retuneSpeedMs,
 *       correctionStrength, humanize, lowLatencyWindow, gateOpenDb, gateCloseDb
 *   } }
 *
 * Telemetry messages (worklet -> main thread, every 6 render quanta):
 *   { type: 'telemetry', timestamp, detectedHz, targetHz, detectedMidi,
 *     targetMidi, centsError, clarity, rms, voiced, gateOpen, pitchRatio }
 */

const TWO_PI = Math.PI * 2;
const QUANTUM = 128;

// ---- Scheduling -------------------------------------------------------------
const HOP_QUANTA = 4; // run a pitch detection hop every 4 render quanta (~10.7 ms @ 48 kHz)
const LOW_WINDOW_EVERY = 2; // evaluate the 2048-sample low-note window on alternate hops
const TELEMETRY_QUANTA = 6; // telemetry cadence: every 6 quanta (~57-62 Hz)

// ---- Analysis ---------------------------------------------------------------
const FAST_WINDOW = 1024; // fast window for notes >= 120 Hz
const LOW_WINDOW = 2048; // long window for low notes (80-120 Hz)
const ANALYSIS_SIZE = 2048; // history ring, also the longest analysis window
const MAX_NSDF_LAG = 1024; // hard cap for NSDF scratch (covers 80 Hz up to 48 kHz; at 96 kHz the low bound rises to ~94 Hz)
const MAX_KEY_MAXIMA = 64;
const DEFAULT_SCALE_INTERVALS = [0, 2, 4, 5, 7, 9, 11]; // C major

const MAX_FAST_HZ = 1200; // highest detectable note
const MIN_FAST_HZ = 120; // lower bound of the fast window search
const LOW_ZONE_HZ = 140; // fast results at/below this are cross-checked with the low window
const MIN_LOW_HZ = 80; // lower bound of the low window search
const MAX_LOW_HZ = 132; // upper bound of the low window search
const MIN_PLAUSIBLE_HZ = 60;
const CLARITY_THRESHOLD = 0.62; // NSDF peak height required to call a frame voiced
const MPM_CUTOFF = 0.88; // McLeod: first key maximum >= cutoff * highest peak wins
const OCTAVE_CONFIRM_FRAMES = 3; // consecutive frames required to accept an octave jump
const OCTAVE_RATIO_LO = 1.85;
const OCTAVE_RATIO_HI = 2.16;
const RMS_FLOOR = 1e-7;

// ---- Pitch shifter ----------------------------------------------------------
const RING_SIZE = 4096;
const D_MIN = 4; // minimum delay (samples) so linear interpolation never reads ahead of the writer
const WINDOW_DEFAULT = 1536;
const WINDOW_LOW_LATENCY = 1024;

// Near-unison transparency: the dual-tap delay line is a comb filter while the
// ratio sits at ~1.0, so the wet path fades out when almost no correction is
// required (< ~7 cents of shift) and is fully engaged above ~27 cents of shift.
const DRY_ZONE_RATIO = 0.004;
const FULL_WET_RATIO = 0.016;

function clampValue(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

class AutotuneProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();

    // Global `sampleRate` of the owning AudioContext (44.1 kHz, 48 kHz, 96 kHz, ...).
    this.sr = sampleRate;

    // ---------------------------------------------------------------------
    // Preallocated scratch buffers (never reallocated inside process())
    // ---------------------------------------------------------------------
    this.analysis = new Float32Array(ANALYSIS_SIZE);
    this.ring = new Float32Array(RING_SIZE);
    this.nsdf = new Float32Array(MAX_NSDF_LAG + 4);
    this.prefix = new Float32Array(ANALYSIS_SIZE + 1);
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

    // Per-sample smoothing constants (depend only on sampleRate)
    this.wetCoeff = 1 - Math.exp(-1 / (0.007 * this.sr));
    this.releaseCoeff = 1 - Math.exp(-1 / (0.018 * this.sr));
    this.gateAttackCoeff = 1 - Math.exp(-1 / (0.004 * this.sr));
    this.gateReleaseCoeff = 1 - Math.exp(-1 / (0.070 * this.sr));

    // ---------------------------------------------------------------------
    // Pitch shifter state
    // ---------------------------------------------------------------------
    this.targetW = WINDOW_DEFAULT;
    this.windowSize = WINDOW_DEFAULT;
    this.pendingWindow = 0;
    this.writeIdx = 0;
    this.phase = 0;
    this.wetMix = 0;
    this.smoothRatio = 1;

    // ---------------------------------------------------------------------
    // Gate state
    // ---------------------------------------------------------------------
    this.levelDbSmooth = -120;
    this.gateOpen = false;
    this.gateEnv = 0;
    this.rms = 0;

    // ---------------------------------------------------------------------
    // Scheduler counters
    // ---------------------------------------------------------------------
    this.quantumCount = 0;
    this.hopCount = 0;
    this.telemetryCounter = 0;

    // ---------------------------------------------------------------------
    // Pitch tracker state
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

  _applyConfig(p) {
    const sr = this.sr;

    if (typeof p.autotuneEnabled === 'boolean') {
      this.autotuneEnabled = p.autotuneEnabled;
    }

    if (typeof p.keyRoot === 'number' && Number.isFinite(p.keyRoot)) {
      this.keyRoot = ((Math.round(p.keyRoot) % 12) + 12) % 12;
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

    // Humanize leaves a little natural life in the tuning: slightly less pull
    // toward the snapped note and a little extra retune time.
    this.effectiveStrength = this.correctionStrength * (1 - 0.15 * this.humanize);
    const tauSec = Math.max(1.5, this.retuneSpeedMs + this.humanize * 18) / 1000;
    this.ratioCoeff = 1 - Math.exp(-1 / (tauSec * sr));

    if (typeof p.lowLatencyWindow === 'boolean') {
      const desired = p.lowLatencyWindow ? WINDOW_LOW_LATENCY : WINDOW_DEFAULT;
      if (desired !== this.targetW) {
        this.targetW = desired;
        if (desired === this.windowSize) {
          this.pendingWindow = 0;
        } else {
          // Window length changes alter the tap delays; switch only while the wet path is silent.
          this.pendingWindow = desired;
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // Pitch detection (McLeod Pitch Method via the Normalized Square Difference)
  // -------------------------------------------------------------------------

  /**
   * Computes the NSDF for lags [1 .. maxLag + 1] over analysis[offset .. offset + W - 1]
   * and picks the pitch with the McLeod rule, restricted to key maxima whose lag lies in
   * [minLag, maxLag]. Writes into `res` (reused object).
   */
  _detect(offset, W, minLag, maxLag, res) {
    res.valid = false;
    res.freq = 0;
    res.clarity = 0;

    const buf = this.analysis;
    const nsdf = this.nsdf;
    const prefix = this.prefix;
    const sr = this.sr;

    // Prefix sums of squares: m(tau) = sum_{j=0}^{W-1-tau} x[j]^2 + sum_{j=tau}^{W-1} x[j]^2
    let total = 0;
    prefix[0] = 0;
    for (let i = 0; i < W; i++) {
      const v = buf[offset + i];
      total += v * v;
      prefix[i + 1] = total;
    }
    if (total < 1e-7) return; // silence / only numeric dust

    const endLag = Math.min(maxLag + 1, W - 2, MAX_NSDF_LAG - 1);

    // NSDF: n(tau) = 2 * sum x[j] * x[j + tau] / m(tau). Computed from lag 1 so the
    // initial positive lobe around tau = 0 can be told apart from real period peaks.
    nsdf[0] = 1;
    for (let tau = 1; tau <= endLag; tau++) {
      const n = W - tau;
      let ac = 0;
      const limit = n - 3;
      let j = 0;
      for (; j < limit; j += 4) {
        const jt = j + tau;
        ac +=
          buf[offset + j] * buf[offset + jt] +
          buf[offset + j + 1] * buf[offset + jt + 1] +
          buf[offset + j + 2] * buf[offset + jt + 2] +
          buf[offset + j + 3] * buf[offset + jt + 3];
      }
      for (; j < n; j++) {
        ac += buf[offset + j] * buf[offset + j + tau];
      }
      const m = prefix[n] + (total - prefix[tau]);
      nsdf[tau] = m > 1e-12 ? (2 * ac) / m : 0;
    }

    // Key maxima: highest NSDF value in each positive region that follows a negative
    // region (the lobe at tau -> 0 is never a period). Only peaks inside [minLag, maxLag] count.
    const keyLags = this.keyLags;
    const keyVals = this.keyVals;
    let count = 0;
    let runVal = -1;
    let runLag = -1;
    let highest = -1;
    let leftInitialLobe = false;

    for (let tau = 1; tau <= maxLag; tau++) {
      const v = nsdf[tau];
      const prev = nsdf[tau - 1];
      if (v > 0) {
        if (!leftInitialLobe) continue; // still inside the tau -> 0 lobe: not a period peak
        if (prev <= 0) {
          runVal = v;
          runLag = tau;
        } else if (v > runVal) {
          runVal = v;
          runLag = tau;
        }
      } else {
        leftInitialLobe = true;
        if (runLag >= minLag && runVal > 0) {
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
    if (runLag >= minLag && runVal > 0 && count < MAX_KEY_MAXIMA) {
      keyLags[count] = runLag;
      keyVals[count] = runVal;
      count++;
      if (runVal > highest) highest = runVal;
    }

    if (count === 0 || highest < CLARITY_THRESHOLD) return;

    // McLeod pick: the first key maximum close to the global maximum (shortest lag = highest pitch).
    const cutoff = highest * MPM_CUTOFF;
    let chosen = count - 1;
    for (let i = 0; i < count; i++) {
      if (keyVals[i] >= cutoff) {
        chosen = i;
        break;
      }
    }

    const p = keyLags[chosen];
    const y1 = keyVals[chosen];

    // Parabolic interpolation around the peak for sub-sample period accuracy.
    let shift = 0;
    if (p - 1 >= 1 && p + 1 <= endLag) {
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

    const freq = sr / period;
    if (!(freq >= MIN_PLAUSIBLE_HZ && freq <= MAX_FAST_HZ + 50)) return;

    res.valid = true;
    res.freq = freq;
    res.clarity = y1;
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
   * 3-frame median smoother + octave-jump hysteresis.
   * Returns the smoothed frequency (0 when unvoiced) and updates this.voiced / this.clarity.
   */
  _acceptCandidate(valid, freq, clarity) {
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

  /** Snap a fractional MIDI note to the nearest note of the configured key/scale (mirrors src/music/scales.ts). */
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

    this.targetMidi = bestMidi;
    this.centsError = (midiFloat - bestMidi) * 100;
    this.targetHz = 440 * Math.pow(2, (bestMidi - 69) / 12);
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
  }

  /** One pitch-detection hop: dual-window MPM + candidate fusion + smoothing + snapping. */
  _runPitchHop() {
    const sr = this.sr;
    const hop = this.hopCount;
    this.hopCount = hop + 1;

    // Fast window: the most recent 1024 samples, covering 120 Hz .. 1200 Hz.
    const fastOffset = ANALYSIS_SIZE - FAST_WINDOW;
    const fastMinLag = Math.max(2, Math.floor(sr / MAX_FAST_HZ));
    const fastMaxLag = Math.min(FAST_WINDOW - 3, Math.floor(sr / MIN_FAST_HZ));
    this._detect(fastOffset, FAST_WINDOW, fastMinLag, fastMaxLag, this.fastRes);

    const fast = this.fastRes;
    const low = this.lowRes;
    const cand = this.candRes;
    cand.valid = false;
    cand.freq = 0;
    cand.clarity = 0;

    // Low window: the full 2048 samples, covering 80 Hz .. 132 Hz, evaluated on alternate
    // hops and only when the fast window lands in (or falls out of) the low zone. This
    // keeps the heavy 2048-sample NSDF off the hot path for normal singing registers.
    const fastInLowZone = !fast.valid || fast.freq <= LOW_ZONE_HZ;
    let lowComputed = false;
    if (hop % LOW_WINDOW_EVERY === 0 && fastInLowZone) {
      const lowMinLag = Math.max(2, Math.floor(sr / MAX_LOW_HZ));
      const lowMaxLag = Math.min(MAX_NSDF_LAG - 1, LOW_WINDOW - 3, Math.ceil(sr / MIN_LOW_HZ) + 1);
      this._detect(0, LOW_WINDOW, lowMinLag, lowMaxLag, low);
      this.lastLowValid = low.valid;
      this.lastLowFreq = low.freq;
      this.lastLowClarity = low.clarity;
      lowComputed = true;
    }

    if (lowComputed) {
      // The 2048-sample window also correlates at integer multiples of any period, so it
      // is only trusted in the low zone (and only when its clarity is competitive).
      const preferLow =
        low.valid && (!fast.valid || low.clarity >= fast.clarity - 0.08);
      if (preferLow) {
        cand.valid = true;
        cand.freq = low.freq;
        cand.clarity = low.clarity;
      } else if (fast.valid) {
        cand.valid = true;
        cand.freq = fast.freq;
        cand.clarity = fast.clarity;
      } else if (low.valid) {
        cand.valid = true;
        cand.freq = low.freq;
        cand.clarity = low.clarity;
      }
    } else if (fast.valid && fast.freq > LOW_ZONE_HZ) {
      // Cached low-note estimate is stale once the voice is clearly above the low zone.
      this.lastLowValid = false;
      cand.valid = true;
      cand.freq = fast.freq;
      cand.clarity = fast.clarity;
    } else if (this.lastLowValid) {
      // Between low-window hops, reuse the cached low-note estimate instead of a boundary artifact.
      cand.valid = true;
      cand.freq = this.lastLowFreq;
      cand.clarity = this.lastLowClarity;
    } else if (fast.valid) {
      cand.valid = true;
      cand.freq = fast.freq;
      cand.clarity = fast.clarity;
    }

    const freq = cand.valid
      ? this._acceptCandidate(true, cand.freq, cand.clarity)
      : this._acceptCandidate(false, 0, 0);

    if (freq > 0 && this.voiced) {
      const midi = 69 + 12 * Math.log2(freq / 440);
      this._snap(midi);
      this.detectedHz = freq;
      this.detectedMidi = midi;
    } else {
      this.detectedHz = 0;
      this.detectedMidi = 0;
      this.targetMidi = 0;
      this.targetHz = 0;
      this.centsError = 0;
    }
  }

  // -------------------------------------------------------------------------
  // Audio render callback
  // -------------------------------------------------------------------------

  process(inputs, outputs) {
    const inputChannels = inputs[0];
    const outputChannels = outputs[0];
    const input = inputChannels && inputChannels.length > 0 ? inputChannels[0] : null;
    const output = outputChannels && outputChannels.length > 0 ? outputChannels[0] : null;
    const inChunk = input || this.silence;
    const n = QUANTUM;

    // ---- 1. Analysis history (always holds the last 2048 input samples) ----
    const analysis = this.analysis;
    analysis.copyWithin(0, n);
    analysis.set(inChunk, ANALYSIS_SIZE - n);

    // ---- 2. Input RMS + smoothed level + noise gate with hysteresis ----
    let sumSq = 0;
    if (input) {
      for (let i = 0; i < n; i++) {
        const v = input[i];
        sumSq += v * v;
      }
    }
    const rms = Math.sqrt(sumSq / n);
    this.rms = rms;
    const levelDb = 20 * Math.log10(rms > RMS_FLOOR ? rms : RMS_FLOOR);
    this.levelDbSmooth += (levelDb - this.levelDbSmooth) * 0.45;
    if (this.gateOpen) {
      if (this.levelDbSmooth < this.gateCloseDb) this.gateOpen = false;
    } else if (this.levelDbSmooth > this.gateOpenDb) {
      this.gateOpen = true;
    }

    // ---- 3. Pitch detection schedule ----
    this.quantumCount++;
    if (this.quantumCount >= HOP_QUANTA) {
      this.quantumCount = 0;
      if (this.gateOpen) this._runPitchHop();
      else this._resetPitchState();
    }

    // ---- 4. Resolve a pending shifter window-size change while the wet path is silent ----
    if (this.pendingWindow !== 0 && this.wetMix < 0.004) {
      this.windowSize = this.pendingWindow;
      this.pendingWindow = 0;
      this.phase = 0;
    }

    // ---- 5. Desired pitch-shift ratio and wet/dry mix for this quantum ----
    const voiced = this.voiced && this.gateOpen;
    const active = voiced && this.autotuneEnabled && this.pendingWindow === 0;

    let wantRatio = 1;
    if (active) {
      const deltaMidi = this.targetMidi - this.detectedMidi;
      wantRatio = Math.pow(2, (deltaMidi * this.effectiveStrength) / 12);
      if (wantRatio < 0.5) wantRatio = 0.5;
      else if (wantRatio > 2) wantRatio = 2;
    }

    let wantWet = 0;
    if (active) {
      const shift = Math.abs(wantRatio - 1);
      wantWet = clampValue((shift - DRY_ZONE_RATIO) / (FULL_WET_RATIO - DRY_ZONE_RATIO), 0, 1);
    }
    const ratioCoeff = active ? this.ratioCoeff : this.releaseCoeff;

    // ---- 6. Per-sample DSP: gate envelope + dual-tap Hann-windowed pitch shifter ----
    const ring = this.ring;
    const halfW = this.windowSize * 0.5;
    const phaseScale = 1 / halfW;
    const gateTarget = this.gateOpen ? 1 : 0;
    const gateCoeff = gateTarget > 0 ? this.gateAttackCoeff : this.gateReleaseCoeff;
    const wetCoeff = this.wetCoeff;

    let writeIdx = this.writeIdx;
    let phase = this.phase;
    let wet = this.wetMix;
    let ratio = this.smoothRatio;
    let gateEnv = this.gateEnv;

    for (let i = 0; i < n; i++) {
      const x = inChunk[i];
      ring[writeIdx] = x;

      // Gate envelope (fast attack, slow release)
      gateEnv += (gateTarget - gateEnv) * gateCoeff;

      // Exponentially smoothed pitch ratio, clamped to [0.5, 2.0]
      ratio += (wantRatio - ratio) * ratioCoeff;
      if (ratio < 0.5) ratio = 0.5;
      else if (ratio > 2) ratio = 2;

      // Smooth wet/dry crossfade
      wet += (wantWet - wet) * wetCoeff;
      if (wet < 0.00002) wet = 0;
      else if (wet > 0.99998) wet = 1;

      // Advance the tap phase: delay must grow at (1 - ratio) samples per sample so the
      // read pointer travels at `ratio` x the write pointer speed.
      phase += (1 - ratio) * phaseScale;
      if (phase >= 1 || phase < 0) phase -= Math.floor(phase);

      // Tap 1 at delay D_MIN + phase * (W / 2), tap 2 at phase + 0.5 (wrapped).
      // Hann gains: g1 = sin^2(pi * phase) = 0.5 - 0.5 cos(2 pi phase), g2 = 1 - g1.
      const c = Math.cos(TWO_PI * phase);
      const g1 = 0.5 - 0.5 * c;
      const g2 = 0.5 + 0.5 * c;
      let phi2 = phase + 0.5;
      if (phi2 >= 1) phi2 -= 1;

      let p1 = writeIdx - (D_MIN + phase * halfW);
      if (p1 < 0) p1 += RING_SIZE;
      const i1 = p1 | 0;
      const f1 = p1 - i1;
      let j1 = i1 + 1;
      if (j1 >= RING_SIZE) j1 = 0;
      const a1 = ring[i1];
      const s1 = a1 + (ring[j1] - a1) * f1;

      let p2 = writeIdx - (D_MIN + phi2 * halfW);
      if (p2 < 0) p2 += RING_SIZE;
      const i2 = p2 | 0;
      const f2 = p2 - i2;
      let j2 = i2 + 1;
      if (j2 >= RING_SIZE) j2 = 0;
      const a2 = ring[i2];
      const s2 = a2 + (ring[j2] - a2) * f2;

      const shifted = s1 * g1 + s2 * g2;
      if (output) output[i] = (x + (shifted - x) * wet) * gateEnv;

      writeIdx++;
      if (writeIdx >= RING_SIZE) writeIdx = 0;
    }

    this.writeIdx = writeIdx;
    this.phase = phase;
    this.wetMix = wet;
    this.smoothRatio = ratio;
    this.gateEnv = gateEnv;

    // ---- 7. Throttled telemetry (every 6 render quanta) ----
    this.telemetryCounter++;
    if (this.telemetryCounter >= TELEMETRY_QUANTA) {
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
