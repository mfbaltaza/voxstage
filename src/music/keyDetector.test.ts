import { describe, expect, it } from 'vitest';
import type { DetectedScaleId } from '../types';
import {
  CHROMA_BINS,
  KRUMHANSL_MAJOR_PROFILE,
  KRUMHANSL_MINOR_PROFILE,
  RealtimeKeyDetector,
  extractChromaFromByteFrequencyData,
  extractChromaFromFloatFrequencyData,
  extractChromaFromMagnitudes,
  matchKeyProfiles,
  pearsonCorrelation,
} from './keyDetector';

const SAMPLE_RATES = [44100, 48000] as const;
const FFT_SIZES = [8192, 16384] as const;

const MAJOR_INTERVALS = [0, 2, 4, 5, 7, 9, 11] as const;
const MINOR_INTERVALS = [0, 2, 3, 5, 7, 8, 10] as const;

type ScaleQuality = DetectedScaleId;
type ToneEntry = readonly [midi: number, amp: number];

function midiHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

function scaleIntervals(scale: ScaleQuality): readonly number[] {
  return scale === 'major' ? MAJOR_INTERVALS : MINOR_INTERVALS;
}

/** Direct 12-bin chromagram helper for matchKeyProfiles / hysteresis tests. */
function scaleChroma(rootPc: number, scale: ScaleQuality, tonicAmp = 2, otherAmp = 1): Float32Array {
  const chroma = new Float32Array(CHROMA_BINS);
  const intervals = scaleIntervals(scale);
  for (const interval of intervals) {
    const pc = (((rootPc + interval) % CHROMA_BINS) + CHROMA_BINS) % CHROMA_BINS;
    chroma[pc] += interval === 0 ? tonicAmp : otherAmp;
  }
  return chroma;
}

/** MIDI note entries for a synthetic scale, with an emphasized tonic. */
function scaleEntries(
  rootPc: number,
  scale: ScaleQuality,
  tonicAmp = 2,
  otherAmp = 1
): ToneEntry[] {
  const rootMidi = 48 + rootPc; // octave 3
  const entries: ToneEntry[] = scaleIntervals(scale).map((interval) => [
    rootMidi + interval,
    interval === 0 ? tonicAmp : otherAmp,
  ]);
  // Emphasize the tonic an octave above as well, similar to real music.
  entries.push([rootMidi + 12, tonicAmp * 0.8]);
  return entries;
}

/** MIDI note entries for a synthetic triad with a bass root. */
function chordEntries(
  rootPc: number,
  quality: ScaleQuality,
  rootAmp = 1.6,
  chordAmp = 1
): ToneEntry[] {
  const rootMidi = 48 + rootPc; // octave 3
  const triadBase = rootMidi + 12; // octave 4
  const third = quality === 'major' ? 4 : 3;
  return [
    [rootMidi, rootAmp],
    [triadBase, chordAmp],
    [triadBase + third, chordAmp],
    [triadBase + 7, chordAmp],
  ];
}

function magnitudesFromEntries(
  entries: readonly ToneEntry[],
  sampleRate: number,
  fftSize: number
): Float32Array {
  const bins = fftSize / 2 + 1;
  const magnitudes = new Float32Array(bins);
  for (const [midi, amp] of entries) {
    const hz = midiHz(midi);
    const bin = Math.round((hz * fftSize) / sampleRate);
    if (bin > 0 && bin < bins) {
      magnitudes[bin] += amp;
    }
  }
  return magnitudes;
}

function dbSpectrumFromMagnitudes(magnitudes: Float32Array, silentDb = -120): Float32Array {
  const db = new Float32Array(magnitudes.length);
  db.fill(silentDb);
  for (let i = 0; i < magnitudes.length; i++) {
    if (magnitudes[i] > 0) {
      db[i] = 20 * Math.log10(magnitudes[i]);
    }
  }
  return db;
}

function dbSpectrumFromEntries(
  entries: readonly ToneEntry[],
  sampleRate: number,
  fftSize: number
): Float32Array {
  return dbSpectrumFromMagnitudes(
    magnitudesFromEntries(entries, sampleRate, fftSize)
  );
}

function byteSpectrumFromEntries(
  entries: readonly ToneEntry[],
  sampleRate: number,
  fftSize: number,
  minDecibels = -100,
  maxDecibels = -30
): Uint8Array {
  const db = dbSpectrumFromEntries(entries, sampleRate, fftSize);
  const bytes = new Uint8Array(db.length);
  for (let i = 0; i < db.length; i++) {
    if (!Number.isFinite(db[i]) || db[i] <= minDecibels) continue;
    const normalized = (db[i] - minDecibels) / (maxDecibels - minDecibels);
    bytes[i] = Math.max(0, Math.min(255, Math.round(normalized * 255)));
  }
  return bytes;
}

function maxOtherBin(chroma: ArrayLike<number>, excludedPc: number): number {
  let max = 0;
  for (let i = 0; i < CHROMA_BINS; i++) {
    if (i !== excludedPc) max = Math.max(max, chroma[i]);
  }
  return max;
}

// ---------------------------------------------------------------------------
// pearsonCorrelation
// ---------------------------------------------------------------------------

describe('pearsonCorrelation', () => {
  it('returns 1 for identical arrays', () => {
    expect(pearsonCorrelation([1, 2, 3, 4, 5], [1, 2, 3, 4, 5])).toBeCloseTo(1, 10);
    expect(
      pearsonCorrelation(new Float32Array([0, 1, 4, 9]), new Float32Array([0, 1, 4, 9]))
    ).toBeCloseTo(1, 10);
  });

  it('returns 1 for positive linear transforms and -1 for inversion', () => {
    expect(pearsonCorrelation([1, 2, 3, 4], [2, 4, 6, 8])).toBeCloseTo(1, 10);
    expect(pearsonCorrelation([1, 2, 3, 4], [4, 3, 2, 1])).toBeCloseTo(-1, 10);
  });

  it('returns 0 for constant, zero, empty, or non-finite arrays', () => {
    expect(pearsonCorrelation([0, 0, 0, 0], [1, 2, 3, 4])).toBe(0);
    expect(pearsonCorrelation([2, 2, 2, 2], [1, 2, 3, 4])).toBe(0);
    expect(pearsonCorrelation([1, 2, 3, 4], [5, 5, 5, 5])).toBe(0);
    expect(pearsonCorrelation([], [])).toBe(0);
    expect(pearsonCorrelation([NaN, NaN], [1, 2])).toBe(0);
  });

  it('always returns a value in [-1, 1]', () => {
    const r = pearsonCorrelation([1, 1, 1, 2], [1, 2, 3, 4]);
    expect(r).toBeGreaterThanOrEqual(-1);
    expect(r).toBeLessThanOrEqual(1);
  });
});

// ---------------------------------------------------------------------------
// extractChromaFromFloatFrequencyData
// ---------------------------------------------------------------------------

describe('extractChromaFromFloatFrequencyData', () => {
  it.each(
    SAMPLE_RATES.flatMap((sampleRate) =>
      FFT_SIZES.map((fftSize) => [sampleRate, fftSize] as const)
    )
  )('maps pure tones to pitch classes (sampleRate=%i, fftSize=%i)', (sampleRate, fftSize) => {
    const tones: ReadonlyArray<{ midi: number; pc: number; name: string }> = [
      { midi: 69, pc: 9, name: 'A4' },
      { midi: 48, pc: 0, name: 'C3' },
      { midi: 66, pc: 6, name: 'F#4' },
    ];

    for (const tone of tones) {
      const db = dbSpectrumFromEntries([[tone.midi, 0.1]], sampleRate, fftSize);
      const result = extractChromaFromFloatFrequencyData(db, sampleRate, fftSize);

      expect(result.isSilent, tone.name).toBe(false);
      expect(result.energy).toBeGreaterThan(0);
      expect(result.chroma).toHaveLength(CHROMA_BINS);
      expect(result.chroma[tone.pc]).toBeCloseTo(1, 4);
      expect(maxOtherBin(result.chroma, tone.pc), tone.name).toBeLessThan(0.01);
    }
  });

  it('extracts a C major chord without leaking into non-chord pitch classes', () => {
    const entries: ToneEntry[] = [
      [60, 1], // C4
      [64, 1], // E4
      [67, 1], // G4
    ];
    const db = dbSpectrumFromEntries(entries, 44100, 16384);
    const result = extractChromaFromFloatFrequencyData(db, 44100, 16384);

    expect(result.isSilent).toBe(false);
    expect(Math.max(...Array.from(result.chroma))).toBeCloseTo(1, 5);
    expect(result.chroma[0]).toBeGreaterThan(0.9); // C
    expect(result.chroma[4]).toBeGreaterThan(0.9); // E
    expect(result.chroma[7]).toBeGreaterThan(0.9); // G
    for (const pc of [1, 2, 3, 5, 6, 8, 9, 10, 11]) {
      expect(result.chroma[pc]).toBeLessThan(0.01);
    }
  });

  it('maps slightly detuned tones cleanly to their nearest semitone', () => {
    const sampleRate = 44100;
    const fftSize = 16384;
    for (const cents of [-20, 20]) {
      const hz = 440 * Math.pow(2, cents / 1200);
      const bin = Math.round((hz * fftSize) / sampleRate);
      const mags = new Float32Array(fftSize / 2 + 1);
      mags[bin] = 0.08;
      const result = extractChromaFromMagnitudes(mags, sampleRate, fftSize);

      expect(result.isSilent).toBe(false);
      expect(result.chroma[9]).toBeGreaterThan(0.98);
    }
  });

  it('returns all-zero chroma and isSilent for silence and sub-threshold bins', () => {
    const sampleRate = 44100;
    const fftSize = 8192;
    const bins = fftSize / 2 + 1;

    for (const silentDb of [-Infinity, -120]) {
      const db = new Float32Array(bins).fill(silentDb);
      const result = extractChromaFromFloatFrequencyData(db, sampleRate, fftSize);
      expect(result.isSilent).toBe(true);
      expect(result.energy).toBe(0);
      expect(Array.from(result.chroma)).toEqual(new Array(CHROMA_BINS).fill(0));
    }

    // -80 dB is below the default -75 dB gate.
    const quiet = dbSpectrumFromEntries([[69, 0.0001]], sampleRate, fftSize);
    const quietResult = extractChromaFromFloatFrequencyData(quiet, sampleRate, fftSize);
    expect(quietResult.isSilent).toBe(true);
    expect(Array.from(quietResult.chroma)).toEqual(new Array(CHROMA_BINS).fill(0));

    // Lowering minDb (and the matching energy floor) lets the same signal through.
    const customResult = extractChromaFromFloatFrequencyData(quiet, sampleRate, fftSize, {
      minDb: -90,
      energyFloor: 1e-9,
    });
    expect(customResult.isSilent).toBe(false);
    expect(customResult.chroma[9]).toBeCloseTo(1, 4);

    // A quiet tone at -60 dB is still above the default gates and detected.
    const quietButAudible = dbSpectrumFromEntries([[69, 0.001]], sampleRate, fftSize);
    const quietAudibleResult = extractChromaFromFloatFrequencyData(
      quietButAudible,
      sampleRate,
      fftSize
    );
    expect(quietAudibleResult.isSilent).toBe(false);
    expect(quietAudibleResult.chroma[9]).toBeCloseTo(1, 4);
  });

  it('respects energyFloor and frequency range options', () => {
    const sampleRate = 44100;
    const fftSize = 8192;
    const quietTone = dbSpectrumFromEntries([[69, 0.01]], sampleRate, fftSize); // ~-40 dB

    const gatedOut = extractChromaFromFloatFrequencyData(quietTone, sampleRate, fftSize, {
      energyFloor: 1,
    });
    expect(gatedOut.isSilent).toBe(true);

    const allowedIn = extractChromaFromFloatFrequencyData(quietTone, sampleRate, fftSize, {
      energyFloor: 1e-6,
    });
    expect(allowedIn.isSilent).toBe(false);

    // A1 (~55 Hz) is below the default 65 Hz lower bound.
    const bassOutOfRange = dbSpectrumFromEntries([[33, 0.1]], sampleRate, fftSize);
    expect(extractChromaFromFloatFrequencyData(bassOutOfRange, sampleRate, fftSize).isSilent).toBe(
      true
    );

    // C2 (~65.4 Hz) is the default lower boundary and should still be captured.
    const c2 = dbSpectrumFromEntries([[36, 0.1]], sampleRate, fftSize);
    const c2Result = extractChromaFromFloatFrequencyData(c2, sampleRate, fftSize);
    expect(c2Result.isSilent).toBe(false);
    expect(c2Result.chroma[0]).toBeCloseTo(1, 4);

    // C7 (~2093 Hz) is above the default 2000 Hz upper bound.
    const highOutOfRange = dbSpectrumFromEntries([[96, 0.1]], sampleRate, fftSize);
    expect(extractChromaFromFloatFrequencyData(highOutOfRange, sampleRate, fftSize).isSilent).toBe(
      true
    );

    // Widened range captures the high note (D7 ~2349 Hz is still above maxHz; use B6 ~1975 Hz).
    const b6 = dbSpectrumFromEntries([[95, 0.1]], sampleRate, fftSize);
    const b6Result = extractChromaFromFloatFrequencyData(b6, sampleRate, fftSize);
    expect(b6Result.isSilent).toBe(false);
    expect(b6Result.chroma[11]).toBeCloseTo(1, 4);

    const extended = extractChromaFromFloatFrequencyData(
      dbSpectrumFromEntries([[33, 0.1]], sampleRate, fftSize),
      sampleRate,
      fftSize,
      { minHz: 50 }
    );
    expect(extended.isSilent).toBe(false);
    expect(extended.chroma[9]).toBeCloseTo(1, 4);
  });

  it('emphasizes the musical core over extreme edges while still capturing bass roots', () => {
    const sampleRate = 44100;
    const fftSize = 8192;
    const bass = extractChromaFromFloatFrequencyData(
      dbSpectrumFromEntries([[36, 0.1]], sampleRate, fftSize), // C2 ~65 Hz
      sampleRate,
      fftSize
    );
    const core = extractChromaFromFloatFrequencyData(
      dbSpectrumFromEntries([[48, 0.1]], sampleRate, fftSize), // C3 ~131 Hz
      sampleRate,
      fftSize
    );
    expect(bass.isSilent).toBe(false);
    expect(core.isSilent).toBe(false);
    expect(bass.chroma[0]).toBeCloseTo(core.chroma[0], 4);
    expect(bass.energy).toBeLessThan(core.energy);
    expect(bass.energy).toBeGreaterThan(0);
  });

  it('reuses outChroma and ignores non-finite FFT bins', () => {
    const sampleRate = 44100;
    const fftSize = 8192;
    const out = new Float32Array(CHROMA_BINS).fill(0.5);

    const cDb = dbSpectrumFromEntries([[60, 0.1]], sampleRate, fftSize);
    const cResult = extractChromaFromFloatFrequencyData(cDb, sampleRate, fftSize, undefined, out);
    expect(cResult.chroma).toBe(out);
    expect(out[0]).toBeCloseTo(1, 4);
    expect(out[9]).toBe(0);

    const aDb = dbSpectrumFromEntries([[69, 0.1]], sampleRate, fftSize);
    const aResult = extractChromaFromFloatFrequencyData(aDb, sampleRate, fftSize, undefined, out);
    expect(aResult.chroma).toBe(out);
    expect(out[9]).toBeCloseTo(1, 4);
    expect(out[0]).toBe(0);

    const bins = fftSize / 2 + 1;
    const corrupt = new Float32Array(bins).fill(-120);
    const aBin = Math.round((440 * fftSize) / sampleRate);
    corrupt[aBin] = NaN;
    corrupt[aBin + 1] = Infinity;
    corrupt[aBin - 1] = -Infinity;
    const corruptResult = extractChromaFromFloatFrequencyData(corrupt, sampleRate, fftSize);
    expect(corruptResult.isSilent).toBe(true);
    expect(Array.from(corruptResult.chroma)).toEqual(new Array(CHROMA_BINS).fill(0));
  });

  it('handles invalid geometry without throwing', () => {
    const silent = extractChromaFromFloatFrequencyData(new Float32Array(0), 0, 0);
    expect(silent.isSilent).toBe(true);
    const reversedRange = extractChromaFromFloatFrequencyData(
      new Float32Array(16).fill(-10),
      44100,
      8192,
      { minHz: 2000, maxHz: 65 }
    );
    expect(reversedRange.isSilent).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// extractChromaFromByteFrequencyData
// ---------------------------------------------------------------------------

describe('extractChromaFromByteFrequencyData', () => {
  it('converts byte FFT magnitudes through the dB range into chroma', () => {
    const sampleRate = 44100;
    const fftSize = 8192;
    const bytes = byteSpectrumFromEntries([[69, 0.01]], sampleRate, fftSize); // ~-40 dB
    const result = extractChromaFromByteFrequencyData(bytes, sampleRate, fftSize);

    expect(result.isSilent).toBe(false);
    expect(result.chroma[9]).toBeCloseTo(1, 3);
    expect(maxOtherBin(result.chroma, 9)).toBeLessThan(0.01);
  });

  it('supports custom minDecibels/maxDecibels and silence', () => {
    const sampleRate = 48000;
    const fftSize = 16384;

    const silent = extractChromaFromByteFrequencyData(
      new Uint8Array(fftSize / 2 + 1),
      sampleRate,
      fftSize
    );
    expect(silent.isSilent).toBe(true);
    expect(Array.from(silent.chroma)).toEqual(new Array(CHROMA_BINS).fill(0));

    const bytes = byteSpectrumFromEntries([[60, 0.005]], sampleRate, fftSize, -90, -20);
    const out = new Float32Array(CHROMA_BINS);
    const result = extractChromaFromByteFrequencyData(
      bytes,
      sampleRate,
      fftSize,
      -90,
      -20,
      { minDb: -75 },
      out
    );
    expect(result.chroma).toBe(out);
    expect(result.isSilent).toBe(false);
    expect(out[0]).toBeCloseTo(1, 3);

    // Quiet signal below minDb gating should be silent.
    const quietBytes = byteSpectrumFromEntries([[60, 0.0001]], sampleRate, fftSize, -100, -30);
    const quiet = extractChromaFromByteFrequencyData(quietBytes, sampleRate, fftSize);
    expect(quiet.isSilent).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// extractChromaFromMagnitudes
// ---------------------------------------------------------------------------

describe('extractChromaFromMagnitudes', () => {
  it.each(
    SAMPLE_RATES.flatMap((sampleRate) =>
      FFT_SIZES.map((fftSize) => [sampleRate, fftSize] as const)
    )
  )('extracts pure tones (sampleRate=%i, fftSize=%i)', (sampleRate, fftSize) => {
    const tones: ReadonlyArray<{ midi: number; pc: number }> = [
      { midi: 69, pc: 9 }, // A4
      { midi: 48, pc: 0 }, // C3
      { midi: 66, pc: 6 }, // F#4
    ];
    for (const tone of tones) {
      const mags = magnitudesFromEntries([[tone.midi, 0.1]], sampleRate, fftSize);
      const result = extractChromaFromMagnitudes(mags, sampleRate, fftSize);
      expect(result.isSilent).toBe(false);
      expect(result.energy).toBeGreaterThan(0);
      expect(result.chroma[tone.pc]).toBeCloseTo(1, 4);
      expect(maxOtherBin(result.chroma, tone.pc)).toBeLessThan(0.01);
    }
  });

  it('extracts chords and normalizes the brightest bin to 1', () => {
    const entries: ToneEntry[] = [
      [48, 2], // C3
      [52, 1], // E3
      [55, 1], // G3
    ];
    const mags = magnitudesFromEntries(entries, 48000, 16384);
    const result = extractChromaFromMagnitudes(mags, 48000, 16384);

    expect(result.isSilent).toBe(false);
    expect(Math.max(...Array.from(result.chroma))).toBeCloseTo(1, 5);
    expect(result.chroma[0]).toBeCloseTo(1, 4);
    expect(result.chroma[4]).toBeGreaterThan(0.4);
    expect(result.chroma[7]).toBeGreaterThan(0.4);
    expect(result.chroma[1]).toBe(0);
  });

  it('treats zero, negative, and non-finite magnitudes as silence', () => {
    const mags = new Float32Array(fftSizeBins());
    mags[10] = -1;
    mags[20] = NaN;
    mags[30] = Infinity;
    const result = extractChromaFromMagnitudes(mags, 44100, 8192);
    expect(result.isSilent).toBe(true);
    expect(result.energy).toBe(0);
    expect(Array.from(result.chroma)).toEqual(new Array(CHROMA_BINS).fill(0));
  });

  it('supports plain number[] input and outChroma reuse', () => {
    const bins = fftSizeBins();
    const mags = new Array<number>(bins).fill(0);
    const bin = Math.round((440 * 8192) / 44100);
    mags[bin] = 0.25;
    const out = new Float32Array(CHROMA_BINS);
    const result = extractChromaFromMagnitudes(mags, 44100, 8192, undefined, out);
    expect(result.chroma).toBe(out);
    expect(out[9]).toBeCloseTo(1, 4);
  });

  it('applies energyFloor and range filtering', () => {
    const mags = new Float32Array(8192 / 2 + 1);
    const bin = Math.round((440 * 8192) / 44100);
    mags[bin] = 1e-3; // energy 1e-6
    expect(extractChromaFromMagnitudes(mags, 44100, 8192, { energyFloor: 1e-5 }).isSilent).toBe(
      true
    );
    expect(extractChromaFromMagnitudes(mags, 44100, 8192, { energyFloor: 1e-7 }).isSilent).toBe(
      false
    );

    const low = new Float32Array(8192 / 2 + 1);
    low[Math.round((40 * 8192) / 44100)] = 1;
    expect(extractChromaFromMagnitudes(low, 44100, 8192).isSilent).toBe(true);
  });
});

function fftSizeBins(): number {
  return 8192 / 2 + 1;
}

// ---------------------------------------------------------------------------
// matchKeyProfiles
// ---------------------------------------------------------------------------

describe('matchKeyProfiles', () => {
  it('exposes canonical 12-bin Krumhansl–Schmuckler profiles', () => {
    expect(CHROMA_BINS).toBe(12);
    expect(KRUMHANSL_MAJOR_PROFILE).toHaveLength(12);
    expect(KRUMHANSL_MINOR_PROFILE).toHaveLength(12);
    expect(KRUMHANSL_MAJOR_PROFILE[0]).toBeCloseTo(6.35, 5);
    expect(KRUMHANSL_MINOR_PROFILE[0]).toBeCloseTo(6.33, 5);
  });

  it('returns all 24 candidates sorted by descending correlation', () => {
    const candidates = matchKeyProfiles(scaleChroma(0, 'major'));
    expect(candidates).toHaveLength(24);

    const seen = new Set<string>();
    for (let i = 0; i < candidates.length; i++) {
      const candidate = candidates[i];
      expect(candidate.keyRoot).toBeGreaterThanOrEqual(0);
      expect(candidate.keyRoot).toBeLessThan(12);
      expect(['major', 'minor']).toContain(candidate.scale);
      expect(candidate.correlation).toBeGreaterThanOrEqual(-1);
      expect(candidate.correlation).toBeLessThanOrEqual(1);
      expect(candidate.confidence).toBeGreaterThanOrEqual(0);
      expect(candidate.confidence).toBeLessThanOrEqual(1);
      if (i > 0) {
        expect(candidates[i - 1].correlation).toBeGreaterThanOrEqual(candidate.correlation);
      }
      seen.add(`${candidate.keyRoot}:${candidate.scale}`);
    }
    expect(seen.size).toBe(24);
  });

  it.each([0, 7, 3, 6])('identifies major keys (root pc %i)', (rootPc) => {
    const candidates = matchKeyProfiles(scaleChroma(rootPc, 'major'));
    expect(candidates[0].keyRoot).toBe(rootPc);
    expect(candidates[0].scale).toBe('major');
    expect(candidates[0].correlation).toBeGreaterThan(0.7);
    expect(candidates[0].confidence).toBeGreaterThanOrEqual(0.55);
  });

  it.each([9, 2, 0, 6])('identifies natural minor keys (root pc %i)', (rootPc) => {
    const candidates = matchKeyProfiles(scaleChroma(rootPc, 'minor'));
    expect(candidates[0].keyRoot).toBe(rootPc);
    expect(candidates[0].scale).toBe('minor');
    expect(candidates[0].correlation).toBeGreaterThan(0.7);
    expect(candidates[0].confidence).toBeGreaterThanOrEqual(0.55);
  });

  it('identifies all 24 major and minor scales consistently across rotations', () => {
    for (let root = 0; root < 12; root++) {
      for (const scale of ['major', 'minor'] as const) {
        const candidates = matchKeyProfiles(scaleChroma(root, scale));
        expect(candidates[0].keyRoot, `${root} ${scale}`).toBe(root);
        expect(candidates[0].scale, `${root} ${scale}`).toBe(scale);
      }
    }
  });

  it('identifies major and natural minor triads', () => {
    for (const root of [0, 7, 3, 6]) {
      const chroma = new Float32Array(CHROMA_BINS);
      chroma[root] = 2;
      chroma[(root + 4) % 12] = 1;
      chroma[(root + 7) % 12] = 1;
      const top = matchKeyProfiles(chroma)[0];
      expect(top.keyRoot).toBe(root);
      expect(top.scale).toBe('major');
    }

    for (const root of [9, 2, 0, 6]) {
      const chroma = new Float32Array(CHROMA_BINS);
      chroma[root] = 2;
      chroma[(root + 3) % 12] = 1;
      chroma[(root + 7) % 12] = 1;
      const top = matchKeyProfiles(chroma)[0];
      expect(top.keyRoot).toBe(root);
      expect(top.scale).toBe('minor');
    }
  });

  it('returns zero confidence for flat or silent chroma', () => {
    for (const chroma of [
      new Array<number>(CHROMA_BINS).fill(0),
      new Array<number>(CHROMA_BINS).fill(1),
      new Array<number>(CHROMA_BINS).fill(0.5),
      new Float32Array(CHROMA_BINS),
    ]) {
      const candidates = matchKeyProfiles(chroma);
      expect(candidates).toHaveLength(24);
      for (const candidate of candidates) {
        expect(candidate.correlation).toBe(0);
        expect(candidate.confidence).toBe(0);
      }
    }
  });

  it('has higher confidence for a clearly separated key than an ambiguous one', () => {
    const clear = matchKeyProfiles(scaleChroma(0, 'major'))[0];
    const equalMajorMinor = new Float32Array(CHROMA_BINS);
    // C major and A minor share all seven pitch classes; equal weighting is ambiguous.
    for (const pc of [0, 2, 4, 5, 7, 9, 11]) equalMajorMinor[pc] = 1;
    const ambiguous = matchKeyProfiles(equalMajorMinor)[0];
    expect(clear.confidence).toBeGreaterThan(ambiguous.confidence);
    expect(clear.confidence).toBeLessThanOrEqual(1);
    expect(ambiguous.confidence).toBeGreaterThanOrEqual(0);
  });
});

// ---------------------------------------------------------------------------
// RealtimeKeyDetector
// ---------------------------------------------------------------------------

describe('RealtimeKeyDetector', () => {
  it('starts in an empty, non-detected state', () => {
    const detector = new RealtimeKeyDetector();
    const snapshot = detector.getSnapshot();
    expect(snapshot.detectedKeyRoot).toBeNull();
    expect(snapshot.detectedScale).toBeNull();
    expect(snapshot.confidence).toBe(0);
    expect(snapshot.candidates).toEqual([]);
    expect(snapshot.isStable).toBe(false);
    expect(snapshot.hasSignal).toBe(false);
    expect(snapshot.framesAnalyzed).toBe(0);
    expect(Array.from(snapshot.chroma)).toEqual(new Array(CHROMA_BINS).fill(0));
    expect(Array.from(snapshot.smoothedChroma)).toEqual(new Array(CHROMA_BINS).fill(0));
  });

  it.each([0, 7, 3, 6])('detects synthetic major scales end-to-end (root pc %i)', (rootPc) => {
    const sampleRate = 44100;
    const fftSize = 8192;
    const detector = new RealtimeKeyDetector();
    const db = dbSpectrumFromEntries(scaleEntries(rootPc, 'major'), sampleRate, fftSize);

    let snapshot = detector.getSnapshot();
    for (let frame = 0; frame < 16; frame++) {
      snapshot = detector.processFloatFrequencyData(db, sampleRate, fftSize);
    }

    expect(snapshot.hasSignal).toBe(true);
    expect(snapshot.framesAnalyzed).toBe(16);
    expect(snapshot.detectedKeyRoot).toBe(rootPc);
    expect(snapshot.detectedScale).toBe('major');
    expect(snapshot.confidence).toBeGreaterThanOrEqual(0.55);
    expect(snapshot.isStable).toBe(true);
    expect(snapshot.candidates).toHaveLength(3);
    expect(snapshot.candidates[0]).toMatchObject({ keyRoot: rootPc, scale: 'major' });
    expect(snapshot.candidates[0].confidence).toBeGreaterThanOrEqual(0.55);
  });

  it.each([9, 2, 0, 6])('detects synthetic natural minor scales end-to-end (root pc %i)', (rootPc) => {
    const sampleRate = 48000;
    const fftSize = 16384;
    const detector = new RealtimeKeyDetector();
    const db = dbSpectrumFromEntries(scaleEntries(rootPc, 'minor'), sampleRate, fftSize);

    let snapshot = detector.getSnapshot();
    for (let frame = 0; frame < 16; frame++) {
      snapshot = detector.processFloatFrequencyData(db, sampleRate, fftSize);
    }

    expect(snapshot.hasSignal).toBe(true);
    expect(snapshot.framesAnalyzed).toBe(16);
    expect(snapshot.detectedKeyRoot).toBe(rootPc);
    expect(snapshot.detectedScale).toBe('minor');
    expect(snapshot.confidence).toBeGreaterThanOrEqual(0.55);
    expect(snapshot.isStable).toBe(true);
    expect(snapshot.candidates).toHaveLength(3);
    expect(snapshot.candidates[0]).toMatchObject({ keyRoot: rootPc, scale: 'minor' });
  });

  it.each([0, 7, 3, 6])('detects synthetic major triads (root pc %i)', (rootPc) => {
    const sampleRate = 44100;
    const fftSize = 8192;
    const detector = new RealtimeKeyDetector();
    const db = dbSpectrumFromEntries(chordEntries(rootPc, 'major'), sampleRate, fftSize);

    let snapshot = detector.getSnapshot();
    for (let frame = 0; frame < 15; frame++) {
      snapshot = detector.processFloatFrequencyData(db, sampleRate, fftSize);
    }

    expect(snapshot.detectedKeyRoot).toBe(rootPc);
    expect(snapshot.detectedScale).toBe('major');
    expect(snapshot.isStable).toBe(true);
  });

  it.each([9, 2, 0, 6])('detects synthetic minor triads (root pc %i)', (rootPc) => {
    const sampleRate = 44100;
    const fftSize = 8192;
    const detector = new RealtimeKeyDetector();
    const db = dbSpectrumFromEntries(chordEntries(rootPc, 'minor'), sampleRate, fftSize);

    let snapshot = detector.getSnapshot();
    for (let frame = 0; frame < 15; frame++) {
      snapshot = detector.processFloatFrequencyData(db, sampleRate, fftSize);
    }

    expect(snapshot.detectedKeyRoot).toBe(rootPc);
    expect(snapshot.detectedScale).toBe('minor');
    expect(snapshot.isStable).toBe(true);
  });

  it('detects a realistic I-V-vi-IV progression in C major', () => {
    const sampleRate = 44100;
    const fftSize = 8192;
    const progression: ReadonlyArray<{ rootPc: number; quality: ScaleQuality }> = [
      { rootPc: 0, quality: 'major' }, // I
      { rootPc: 7, quality: 'major' }, // V
      { rootPc: 9, quality: 'minor' }, // vi
      { rootPc: 5, quality: 'major' }, // IV
    ];

    const detector = new RealtimeKeyDetector();
    let snapshot = detector.getSnapshot();

    for (let cycle = 0; cycle < 2; cycle++) {
      for (const chord of progression) {
        const db = dbSpectrumFromEntries(
          chordEntries(chord.rootPc, chord.quality),
          sampleRate,
          fftSize
        );
        for (let frame = 0; frame < 3; frame++) {
          snapshot = detector.processFloatFrequencyData(db, sampleRate, fftSize);
        }
      }
    }

    expect(snapshot.hasSignal).toBe(true);
    expect(snapshot.framesAnalyzed).toBe(24);
    expect(snapshot.detectedKeyRoot).toBe(0);
    expect(snapshot.detectedScale).toBe('major');
    expect(snapshot.confidence).toBeGreaterThanOrEqual(0.55);
    expect(snapshot.isStable).toBe(true);
  });

  it('detects a realistic i-VI-III-VII progression resolving to A minor', () => {
    const sampleRate = 44100;
    const fftSize = 8192;
    const progression: ReadonlyArray<{ rootPc: number; quality: ScaleQuality }> = [
      { rootPc: 9, quality: 'minor' }, // i (Am)
      { rootPc: 5, quality: 'major' }, // VI (F)
      { rootPc: 0, quality: 'major' }, // III (C)
      { rootPc: 7, quality: 'major' }, // VII (G)
      { rootPc: 9, quality: 'minor' }, // resolves back to tonic i (Am)
    ];

    const detector = new RealtimeKeyDetector();
    let snapshot = detector.getSnapshot();

    for (let cycle = 0; cycle < 2; cycle++) {
      for (const chord of progression) {
        const db = dbSpectrumFromEntries(
          chordEntries(chord.rootPc, chord.quality),
          sampleRate,
          fftSize
        );
        for (let frame = 0; frame < 4; frame++) {
          snapshot = detector.processFloatFrequencyData(db, sampleRate, fftSize);
        }
      }
    }

    expect(snapshot.hasSignal).toBe(true);
    expect(snapshot.detectedKeyRoot).toBe(9);
    expect(snapshot.detectedScale).toBe('minor');
    expect(snapshot.confidence).toBeGreaterThanOrEqual(0.55);
    expect(snapshot.isStable).toBe(true);
  });

  it.each([
    { shift: 3, expectedRoot: 3 },
    { shift: -2, expectedRoot: 10 },
  ])(
    'detects a transposed karaoke cover ($shift semitones -> root pc $expectedRoot)',
    ({ shift, expectedRoot }) => {
      const sampleRate = 48000;
      const fftSize = 16384;
      const baseProgression: ReadonlyArray<{ rootPc: number; quality: ScaleQuality }> = [
        { rootPc: 0, quality: 'major' },
        { rootPc: 7, quality: 'major' },
        { rootPc: 9, quality: 'minor' },
        { rootPc: 5, quality: 'major' },
      ];

      const detector = new RealtimeKeyDetector();
      let snapshot = detector.getSnapshot();

      for (let cycle = 0; cycle < 2; cycle++) {
        for (const chord of baseProgression) {
          const transposedEntries: ToneEntry[] = chordEntries(chord.rootPc, chord.quality).map(
            ([midi, amp]) => [midi + shift, amp] as const
          );
          const db = dbSpectrumFromEntries(transposedEntries, sampleRate, fftSize);
          for (let frame = 0; frame < 2; frame++) {
            snapshot = detector.processFloatFrequencyData(db, sampleRate, fftSize);
          }
        }
      }

      expect(snapshot.hasSignal).toBe(true);
      expect(snapshot.detectedKeyRoot).toBe(expectedRoot);
      expect(snapshot.detectedScale).toBe('major');
      expect(snapshot.confidence).toBeGreaterThanOrEqual(0.55);
      expect(snapshot.isStable).toBe(true);
    }
  );

  it('produces no detection during silence', () => {
    const sampleRate = 44100;
    const fftSize = 8192;
    const detector = new RealtimeKeyDetector();
    const silent = new Float32Array(fftSize / 2 + 1).fill(-120);

    let snapshot = detector.getSnapshot();
    for (let frame = 0; frame < 5; frame++) {
      snapshot = detector.processFloatFrequencyData(silent, sampleRate, fftSize);
      expect(snapshot.hasSignal).toBe(false);
      expect(snapshot.framesAnalyzed).toBe(0);
      expect(snapshot.detectedKeyRoot).toBeNull();
      expect(snapshot.detectedScale).toBeNull();
      expect(snapshot.confidence).toBe(0);
      expect(snapshot.candidates).toEqual([]);
      expect(snapshot.isStable).toBe(false);
      expect(Array.from(snapshot.chroma)).toEqual(new Array(CHROMA_BINS).fill(0));
      expect(Array.from(snapshot.smoothedChroma)).toEqual(new Array(CHROMA_BINS).fill(0));
    }
  });

  it('preserves the detected key and smoothed chroma through brief silence pauses', () => {
    const sampleRate = 44100;
    const fftSize = 8192;
    const detector = new RealtimeKeyDetector();
    const cDb = dbSpectrumFromEntries(scaleEntries(0, 'major'), sampleRate, fftSize);
    const silence = new Float32Array(fftSize / 2 + 1).fill(-Infinity);

    let snapshot = detector.getSnapshot();
    for (let frame = 0; frame < 16; frame++) {
      snapshot = detector.processFloatFrequencyData(cDb, sampleRate, fftSize);
    }

    expect(snapshot.detectedKeyRoot).toBe(0);
    expect(snapshot.detectedScale).toBe('major');
    expect(snapshot.isStable).toBe(true);

    const beforePause = snapshot;
    for (let frame = 0; frame < 3; frame++) {
      snapshot = detector.processFloatFrequencyData(silence, sampleRate, fftSize);
      expect(snapshot.hasSignal).toBe(false);
      expect(snapshot.detectedKeyRoot).toBe(0);
      expect(snapshot.detectedScale).toBe('major');
      expect(snapshot.confidence).toBeCloseTo(beforePause.confidence, 6);
      expect(snapshot.framesAnalyzed).toBe(16);
      expect(snapshot.isStable).toBe(true);
      expect(Array.from(snapshot.smoothedChroma)).toEqual(
        Array.from(beforePause.smoothedChroma)
      );
      expect(Array.from(snapshot.chroma)).toEqual(new Array(CHROMA_BINS).fill(0));
      expect(snapshot.candidates).toEqual(beforePause.candidates);
    }

    // Explicit silent chroma frames (processChroma) also preserve state.
    const full = new Array<number>(CHROMA_BINS).fill(1);
    snapshot = detector.processChroma(full, true);
    expect(snapshot.hasSignal).toBe(false);
    expect(snapshot.detectedKeyRoot).toBe(0);
    expect(snapshot.framesAnalyzed).toBe(16);
    expect(Array.from(snapshot.smoothedChroma)).toEqual(
      Array.from(beforePause.smoothedChroma)
    );

    // Resuming the signal continues from the accumulated state.
    snapshot = detector.processFloatFrequencyData(cDb, sampleRate, fftSize);
    expect(snapshot.hasSignal).toBe(true);
    expect(snapshot.framesAnalyzed).toBe(17);
    expect(snapshot.detectedKeyRoot).toBe(0);
    expect(snapshot.detectedScale).toBe('major');
  });

  it('ramps smoothing quickly on the first frames and applies steady smoothing afterwards', () => {
    const detector = new RealtimeKeyDetector({ smoothingAlpha: 0.2, minFramesForResult: 1 });
    const a = scaleChroma(0, 'major');
    const b = scaleChroma(6, 'major');

    let snapshot = detector.processChroma(a);
    // First frame effectiveAlpha = max(0.2, 1/1) = 1.
    for (let i = 0; i < CHROMA_BINS; i++) {
      expect(snapshot.smoothedChroma[i]).toBeCloseTo(a[i], 5);
    }

    snapshot = detector.processChroma(b);
    // Second frame effectiveAlpha = max(0.2, 1/2) = 0.5.
    for (let i = 0; i < CHROMA_BINS; i++) {
      expect(snapshot.smoothedChroma[i]).toBeCloseTo(a[i] + 0.5 * (b[i] - a[i]), 5);
    }

    const beforeThird = snapshot.smoothedChroma;
    snapshot = detector.processChroma(b);
    // Third frame effectiveAlpha = max(0.2, 1/3) = 1/3.
    for (let i = 0; i < CHROMA_BINS; i++) {
      expect(snapshot.smoothedChroma[i]).toBeCloseTo(
        beforeThird[i] + (1 / 3) * (b[i] - beforeThird[i]),
        5
      );
    }

    // Once 1 / framesAnalyzed drops below smoothingAlpha, the configured alpha applies.
    for (let frame = 4; frame <= 5; frame++) {
      const prev = snapshot.smoothedChroma;
      snapshot = detector.processChroma(b);
      const alpha = frame === 4 ? 0.25 : 0.2;
      for (let i = 0; i < CHROMA_BINS; i++) {
        expect(snapshot.smoothedChroma[i]).toBeCloseTo(prev[i] + alpha * (b[i] - prev[i]), 5);
      }
    }
  });

  it('withholds key detection until minFramesForResult frames have been analyzed', () => {
    const detector = new RealtimeKeyDetector({ minFramesForResult: 3 });
    const c = scaleChroma(0, 'major');

    let snapshot = detector.processChroma(c);
    expect(snapshot.hasSignal).toBe(true);
    expect(snapshot.framesAnalyzed).toBe(1);
    expect(snapshot.detectedKeyRoot).toBeNull();
    expect(snapshot.confidence).toBe(0);
    expect(snapshot.isStable).toBe(false);

    snapshot = detector.processChroma(c);
    expect(snapshot.framesAnalyzed).toBe(2);
    expect(snapshot.detectedKeyRoot).toBeNull();

    snapshot = detector.processChroma(c);
    expect(snapshot.framesAnalyzed).toBe(3);
    expect(snapshot.detectedKeyRoot).toBe(0);
    expect(snapshot.detectedScale).toBe('major');
    expect(snapshot.confidence).toBeGreaterThan(0);
  });

  it('ignores brief noisy glitches and switches only after sustained challenger frames', () => {
    const detector = new RealtimeKeyDetector({
      smoothingAlpha: 0.25,
      minFramesForResult: 2,
      hysteresisMargin: 0.045,
      switchConfirmFrames: 4,
      stableFramesRequired: 8,
      stableConfidenceThreshold: 0.55,
    });
    const cMajor = scaleChroma(0, 'major');
    const fsMajor = scaleChroma(6, 'major');

    let snapshot = detector.getSnapshot();
    for (let frame = 0; frame < 12; frame++) {
      snapshot = detector.processChroma(cMajor);
    }
    expect(snapshot.detectedKeyRoot).toBe(0);
    expect(snapshot.detectedScale).toBe('major');
    expect(snapshot.isStable).toBe(true);

    // A short 2-frame glitch must not flip the locked key.
    for (let frame = 0; frame < 2; frame++) {
      snapshot = detector.processChroma(fsMajor);
      expect(snapshot.detectedKeyRoot).toBe(0);
      expect(snapshot.detectedScale).toBe('major');
    }

    // Returning to the original key keeps everything intact.
    snapshot = detector.processChroma(cMajor);
    expect(snapshot.detectedKeyRoot).toBe(0);
    expect(snapshot.detectedScale).toBe('major');

    // Sustained change: not instant, but eventually switches cleanly.
    let framesToSwitch: number | null = null;
    for (let frame = 1; frame <= 40; frame++) {
      snapshot = detector.processChroma(fsMajor);
      if (frame === 1) {
        expect(snapshot.detectedKeyRoot).toBe(0);
      }
      if (snapshot.detectedKeyRoot === 6 && framesToSwitch === null) {
        framesToSwitch = frame;
      }
    }

    expect(framesToSwitch).not.toBeNull();
    expect(framesToSwitch ?? 0).toBeGreaterThanOrEqual(4);
    expect(snapshot.detectedKeyRoot).toBe(6);
    expect(snapshot.detectedScale).toBe('major');
    expect(snapshot.confidence).toBeGreaterThanOrEqual(0.55);
    expect(snapshot.isStable).toBe(true);
  });

  it('requires a challenger to beat the locked key by the hysteresis margin', () => {
    const detector = new RealtimeKeyDetector({
      smoothingAlpha: 1,
      minFramesForResult: 1,
      hysteresisMargin: 2.5, // impossible to beat by this margin (r is in [-1, 1])
      switchConfirmFrames: 2,
      stableFramesRequired: 2,
    });
    let snapshot = detector.getSnapshot();

    for (let frame = 0; frame < 4; frame++) {
      snapshot = detector.processChroma(scaleChroma(0, 'major'));
    }
    expect(snapshot.detectedKeyRoot).toBe(0);

    for (let frame = 0; frame < 10; frame++) {
      snapshot = detector.processChroma(scaleChroma(6, 'major'));
      expect(snapshot.detectedKeyRoot).toBe(0);
      expect(snapshot.detectedScale).toBe('major');
    }
  });

  it('reset clears all state and prevents stale bias in subsequent detection', () => {
    const detector = new RealtimeKeyDetector({
      smoothingAlpha: 0.3,
      minFramesForResult: 1,
      switchConfirmFrames: 2,
      stableFramesRequired: 3,
    });
    const cMajor = scaleChroma(0, 'major');
    const fsMajor = scaleChroma(6, 'major');

    let snapshot = detector.getSnapshot();
    for (let frame = 0; frame < 10; frame++) {
      snapshot = detector.processChroma(cMajor);
    }
    expect(snapshot.detectedKeyRoot).toBe(0);
    expect(snapshot.isStable).toBe(true);

    detector.reset();
    snapshot = detector.getSnapshot();
    expect(snapshot.detectedKeyRoot).toBeNull();
    expect(snapshot.detectedScale).toBeNull();
    expect(snapshot.confidence).toBe(0);
    expect(snapshot.candidates).toEqual([]);
    expect(snapshot.isStable).toBe(false);
    expect(snapshot.hasSignal).toBe(false);
    expect(snapshot.framesAnalyzed).toBe(0);
    expect(Array.from(snapshot.chroma)).toEqual(new Array(CHROMA_BINS).fill(0));
    expect(Array.from(snapshot.smoothedChroma)).toEqual(new Array(CHROMA_BINS).fill(0));

    // First frame after reset ramps at alpha = 1, so no C-major residue remains.
    snapshot = detector.processChroma(fsMajor);
    expect(snapshot.framesAnalyzed).toBe(1);
    expect(snapshot.detectedKeyRoot).toBe(6);
    expect(snapshot.detectedScale).toBe('major');
    for (let i = 0; i < CHROMA_BINS; i++) {
      expect(snapshot.smoothedChroma[i]).toBeCloseTo(fsMajor[i], 5);
    }
  });

  it('returns defensive snapshot copies from getSnapshot and process methods', () => {
    const detector = new RealtimeKeyDetector({ minFramesForResult: 1 });
    const cMajor = scaleChroma(0, 'major');
    const consumed = detector.processChroma(cMajor);
    consumed.chroma[0] = 999;
    consumed.smoothedChroma[0] = 999;
    consumed.candidates[0].correlation = 999;

    const fromGet = detector.getSnapshot();
    expect(fromGet.chroma[0]).not.toBe(999);
    expect(fromGet.smoothedChroma[0]).not.toBe(999);
    expect(fromGet.candidates[0].correlation).not.toBe(999);

    fromGet.chroma[1] = 777;
    const secondGet = detector.getSnapshot();
    expect(secondGet.chroma[1]).not.toBe(777);
  });
});
