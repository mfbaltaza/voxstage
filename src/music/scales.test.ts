import { describe, expect, it } from 'vitest';
import type { ScaleId } from '../types';
import {
  NOTE_NAMES,
  SCALE_DEFINITIONS,
  formatKeyScale,
  hzToMidi,
  isMidiInScale,
  midiToHz,
  midiToNoteName,
  snapMidiToScale,
} from './scales';

const ALL_SCALES = Object.keys(SCALE_DEFINITIONS) as ScaleId[];

/** Max distance (in semitones) from any pitch to the nearest scale note, i.e. half the largest gap. */
function maxSnapDistanceSemitones(scale: ScaleId): number {
  const intervals = [...SCALE_DEFINITIONS[scale].intervals].sort((a, b) => a - b);
  let largestGap = 0;
  for (let i = 0; i < intervals.length; i++) {
    const next = i + 1 < intervals.length ? intervals[i + 1] : intervals[0] + 12;
    largestGap = Math.max(largestGap, next - intervals[i]);
  }
  return largestGap / 2;
}

// ---------------------------------------------------------------------------
// hzToMidi
// ---------------------------------------------------------------------------

describe('hzToMidi', () => {
  it('maps concert-A reference frequencies to the expected MIDI numbers', () => {
    expect(hzToMidi(440)).toBeCloseTo(69, 10);
    expect(hzToMidi(880)).toBeCloseTo(81, 10);
    expect(hzToMidi(220)).toBeCloseTo(57, 10);
    expect(hzToMidi(110)).toBeCloseTo(45, 10);
    expect(hzToMidi(1760)).toBeCloseTo(93, 10);
  });

  it('maps equal-tempered note frequencies to fractional MIDI values', () => {
    expect(hzToMidi(261.6255653005986)).toBeCloseTo(60, 8); // C4
    expect(hzToMidi(329.6275569128699)).toBeCloseTo(64, 8); // E4
    expect(hzToMidi(493.8833012561241)).toBeCloseTo(71, 8); // B4
    expect(hzToMidi(20)).toBeCloseTo(69 + 12 * Math.log2(20 / 440), 10);
    expect(hzToMidi(1000)).toBeCloseTo(69 + 12 * Math.log2(1000 / 440), 10);
  });

  it('returns fractional values for detuned pitches (cents accuracy)', () => {
    // +50 cents above A4
    expect(hzToMidi(440 * Math.pow(2, 0.5 / 12))).toBeCloseTo(69.5, 10);
    // -50 cents below A4
    expect(hzToMidi(440 * Math.pow(2, -0.5 / 12))).toBeCloseTo(68.5, 10);
  });

  it('returns 0 for zero, negative and non-finite inputs', () => {
    expect(hzToMidi(0)).toBe(0);
    expect(hzToMidi(-440)).toBe(0);
    expect(hzToMidi(-0.0001)).toBe(0);
    expect(hzToMidi(NaN)).toBe(0);
    expect(hzToMidi(Infinity)).toBe(0);
    expect(hzToMidi(-Infinity)).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// midiToHz
// ---------------------------------------------------------------------------

describe('midiToHz', () => {
  it('maps reference MIDI notes to the expected frequencies', () => {
    expect(midiToHz(69)).toBeCloseTo(440, 10);
    expect(midiToHz(57)).toBeCloseTo(220, 10);
    expect(midiToHz(81)).toBeCloseTo(880, 10);
    expect(midiToHz(33)).toBeCloseTo(55, 10); // A1
    expect(midiToHz(60)).toBeCloseTo(261.6255653005986, 8); // C4
    expect(midiToHz(0)).toBeCloseTo(8.175798915643707, 8); // C-1
  });

  it('handles fractional MIDI numbers (including negative values)', () => {
    expect(midiToHz(69.5)).toBeCloseTo(440 * Math.pow(2, 0.5 / 12), 10);
    expect(midiToHz(68.5)).toBeCloseTo(440 * Math.pow(2, -0.5 / 12), 10);
    expect(midiToHz(-12)).toBeCloseTo(440 * Math.pow(2, (-12 - 69) / 12), 10);
    expect(midiToHz(12) / midiToHz(0)).toBeCloseTo(2, 10); // one octave = x2
  });

  it('is the inverse of hzToMidi across the piano range', () => {
    for (let midi = 21; midi <= 108; midi++) {
      expect(hzToMidi(midiToHz(midi))).toBeCloseTo(midi, 9);
    }
    for (const hz of [55, 110, 220, 440, 880, 3520]) {
      expect(midiToHz(hzToMidi(hz))).toBeCloseTo(hz, 8);
    }
  });
});

// ---------------------------------------------------------------------------
// midiToNoteName
// ---------------------------------------------------------------------------

describe('midiToNoteName', () => {
  it('names natural notes with the correct scientific-pitch octave', () => {
    expect(midiToNoteName(60)).toBe('C4');
    expect(midiToNoteName(62)).toBe('D4');
    expect(midiToNoteName(64)).toBe('E4');
    expect(midiToNoteName(65)).toBe('F4');
    expect(midiToNoteName(67)).toBe('G4');
    expect(midiToNoteName(69)).toBe('A4');
    expect(midiToNoteName(71)).toBe('B4');
    expect(midiToNoteName(72)).toBe('C5');
  });

  it('uses the flat spelling convention from NOTE_NAMES for black keys', () => {
    // C# / Eb / F# / Ab / Bb
    expect(midiToNoteName(61)).toBe('C#4');
    expect(midiToNoteName(63)).toBe('Eb4');
    expect(midiToNoteName(66)).toBe('F#4');
    expect(midiToNoteName(68)).toBe('Ab4');
    expect(midiToNoteName(70)).toBe('Bb4');
    for (let pc = 0; pc < 12; pc++) {
      expect(midiToNoteName(60 + pc)).toBe(`${NOTE_NAMES[pc]}4`);
    }
  });

  it('handles the extremes of the MIDI range and negative notes', () => {
    expect(midiToNoteName(0)).toBe('C-1');
    expect(midiToNoteName(12)).toBe('C0');
    expect(midiToNoteName(21)).toBe('A0');
    expect(midiToNoteName(108)).toBe('C8');
    expect(midiToNoteName(127)).toBe('G9');
    expect(midiToNoteName(-1)).toBe('B-2');
    expect(midiToNoteName(-12)).toBe('C-2');
  });

  it('rounds fractional MIDI values to the nearest semitone (half rounds up)', () => {
    expect(midiToNoteName(60.0)).toBe('C4');
    expect(midiToNoteName(60.4)).toBe('C4');
    expect(midiToNoteName(60.5)).toBe('C#4');
    expect(midiToNoteName(61.49)).toBe('C#4');
    expect(midiToNoteName(70.5)).toBe('B4');
    expect(midiToNoteName(71.5)).toBe('C5');
  });
});

// ---------------------------------------------------------------------------
// isMidiInScale
// ---------------------------------------------------------------------------

describe('isMidiInScale', () => {
  it('accepts exactly the seven notes of C major and rejects the rest', () => {
    const inScale = [60, 62, 64, 65, 67, 69, 71, 72, 74, 76];
    const outOfScale = [61, 63, 66, 68, 70, 73, 75];
    for (const m of inScale) expect(isMidiInScale(m, 0, 'major'), `midi ${m}`).toBe(true);
    for (const m of outOfScale) expect(isMidiInScale(m, 0, 'major'), `midi ${m}`).toBe(false);
  });

  it('handles A natural minor (relative minor of C major)', () => {
    const inScale = [57, 59, 60, 62, 64, 65, 67, 69, 71, 72];
    const outOfScale = [58, 61, 63, 66, 68, 70, 73];
    for (const m of inScale) expect(isMidiInScale(m, 9, 'minor'), `midi ${m}`).toBe(true);
    for (const m of outOfScale) expect(isMidiInScale(m, 9, 'minor'), `midi ${m}`).toBe(false);
  });

  it('transposes correctly to other key roots (D major, F# major, Eb major)', () => {
    // D major: D E F# G A B C#
    for (const m of [62, 64, 66, 67, 69, 71, 73]) expect(isMidiInScale(m, 2, 'major')).toBe(true);
    for (const m of [60, 63, 65, 68, 70, 72]) expect(isMidiInScale(m, 2, 'major')).toBe(false);

    // F# major: F# G# A# B C# D# E#(=F)
    for (const m of [66, 68, 70, 71, 73, 75, 77]) expect(isMidiInScale(m, 6, 'major')).toBe(true);
    expect(isMidiInScale(72, 6, 'major')).toBe(false); // C natural is not in F# major

    // Eb major: Eb F G Ab Bb C D
    for (const m of [63, 65, 67, 68, 70, 72, 74]) expect(isMidiInScale(m, 3, 'major')).toBe(true);
    expect(isMidiInScale(64, 3, 'major')).toBe(false); // E natural
  });

  it('treats every pitch class as in-scale for chromatic', () => {
    for (const keyRoot of [0, 3, 7, 9, 11]) {
      for (let m = 48; m <= 84; m++) {
        expect(isMidiInScale(m, keyRoot, 'chromatic')).toBe(true);
      }
    }
  });

  it('handles pentatonic scales correctly', () => {
    // C major pentatonic: C D E G A
    for (const m of [60, 62, 64, 67, 69, 72, 74, 76, 79, 81]) {
      expect(isMidiInScale(m, 0, 'pentatonicMajor'), `midi ${m}`).toBe(true);
    }
    for (const m of [61, 63, 65, 66, 68, 70, 71]) {
      expect(isMidiInScale(m, 0, 'pentatonicMajor'), `midi ${m}`).toBe(false);
    }

    // A minor pentatonic: A C D E G
    for (const m of [57, 60, 62, 64, 67, 69, 72, 74, 76, 79]) {
      expect(isMidiInScale(m, 9, 'pentatonicMinor'), `midi ${m}`).toBe(true);
    }
    for (const m of [58, 59, 61, 63, 65, 66, 68, 70, 71]) {
      expect(isMidiInScale(m, 9, 'pentatonicMinor'), `midi ${m}`).toBe(false);
    }
  });

  it('supports blues, dorian and mixolydian interval sets', () => {
    // C blues: C Eb F F# G Bb
    for (const m of [60, 63, 65, 66, 67, 70]) expect(isMidiInScale(m, 0, 'blues')).toBe(true);
    for (const m of [61, 62, 64, 68, 69, 71]) expect(isMidiInScale(m, 0, 'blues')).toBe(false);

    // D dorian: D E F G A B C
    for (const m of [62, 64, 65, 67, 69, 71, 72]) expect(isMidiInScale(m, 2, 'dorian')).toBe(true);
    expect(isMidiInScale(73, 2, 'dorian')).toBe(false); // C#
    expect(isMidiInScale(66, 2, 'dorian')).toBe(false); // F#

    // G mixolydian: G A B C D E F
    for (const m of [67, 69, 71, 72, 74, 76, 77]) expect(isMidiInScale(m, 7, 'mixolydian')).toBe(true);
    expect(isMidiInScale(78, 7, 'mixolydian')).toBe(false); // F#
    expect(isMidiInScale(75, 7, 'mixolydian')).toBe(false); // Eb
  });

  it('is periodic across octaves and tolerates out-of-range keyRoot values', () => {
    for (const scale of ALL_SCALES) {
      for (const keyRoot of [0, 2, 5, 9, 11]) {
        for (let m = 36; m <= 84; m++) {
          const base = isMidiInScale(m, keyRoot, scale);
          expect(isMidiInScale(m + 12, keyRoot, scale)).toBe(base);
          expect(isMidiInScale(m - 12, keyRoot, scale)).toBe(base);
        }
      }
    }
    // keyRoot 12 behaves like C, keyRoot -3 behaves like A
    expect(isMidiInScale(61, 12, 'major')).toBe(isMidiInScale(61, 0, 'major'));
    expect(isMidiInScale(69, -3, 'minor')).toBe(isMidiInScale(69, 9, 'minor'));
    // Negative MIDI numbers wrap correctly: MIDI -1 = B-2, which is in C major
    expect(isMidiInScale(-1, 0, 'major')).toBe(true);
    expect(isMidiInScale(-2, 0, 'major')).toBe(false); // Bb-2
  });

  it('marks the root of every scale as in-scale', () => {
    for (const scale of ALL_SCALES) {
      for (const keyRoot of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]) {
        expect(isMidiInScale(60 + keyRoot, keyRoot, scale), `${scale} root ${keyRoot}`).toBe(true);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// snapMidiToScale
// ---------------------------------------------------------------------------

describe('snapMidiToScale — Major', () => {
  it('leaves every note of C major untouched with zero cents error', () => {
    for (const m of [60, 62, 64, 65, 67, 69, 71, 72]) {
      const res = snapMidiToScale(m, 0, 'major');
      expect(res.targetMidi, `midi ${m}`).toBe(m);
      expect(res.centsError, `midi ${m}`).toBeCloseTo(0, 12);
      expect(Object.is(res.centsError, -0)).toBe(false);
    }
  });

  it('snaps off-key notes in C major to the nearest scale degree with signed cents error', () => {
    expect(snapMidiToScale(60.3, 0, 'major')).toEqual({ targetMidi: 60, centsError: expect.closeTo(30, 9) });
    expect(snapMidiToScale(61.2, 0, 'major')).toEqual({ targetMidi: 62, centsError: expect.closeTo(-80, 9) });
    expect(snapMidiToScale(61.8, 0, 'major')).toEqual({ targetMidi: 62, centsError: expect.closeTo(-20, 9) });
    expect(snapMidiToScale(63.4, 0, 'major')).toEqual({ targetMidi: 64, centsError: expect.closeTo(-60, 9) });
    expect(snapMidiToScale(66.4, 0, 'major')).toEqual({ targetMidi: 67, centsError: expect.closeTo(-60, 9) });
    expect(snapMidiToScale(68.1, 0, 'major')).toEqual({ targetMidi: 69, centsError: expect.closeTo(-90, 9) });
    expect(snapMidiToScale(70.25, 0, 'major')).toEqual({ targetMidi: 71, centsError: expect.closeTo(-75, 9) });
  });

  it('breaks exact ties toward the lower candidate (C#→C, F#→F, B/C boundary→B)', () => {
    expect(snapMidiToScale(61.0, 0, 'major')).toEqual({ targetMidi: 60, centsError: expect.closeTo(100, 9) });
    expect(snapMidiToScale(66.0, 0, 'major')).toEqual({ targetMidi: 65, centsError: expect.closeTo(100, 9) });
    expect(snapMidiToScale(68.0, 0, 'major')).toEqual({ targetMidi: 67, centsError: expect.closeTo(100, 9) });
    expect(snapMidiToScale(70.0, 0, 'major')).toEqual({ targetMidi: 69, centsError: expect.closeTo(100, 9) });
    expect(snapMidiToScale(71.5, 0, 'major')).toEqual({ targetMidi: 71, centsError: expect.closeTo(50, 9) });
    expect(snapMidiToScale(59.5, 0, 'major')).toEqual({ targetMidi: 59, centsError: expect.closeTo(50, 9) });
  });

  it('handles half-step boundaries where both neighbours are in scale (E/F, B/C)', () => {
    expect(snapMidiToScale(64.9, 0, 'major')).toEqual({ targetMidi: 65, centsError: expect.closeTo(-10, 9) });
    expect(snapMidiToScale(65.1, 0, 'major')).toEqual({ targetMidi: 65, centsError: expect.closeTo(10, 9) });
    expect(snapMidiToScale(71.4, 0, 'major')).toEqual({ targetMidi: 71, centsError: expect.closeTo(40, 9) });
    expect(snapMidiToScale(71.6, 0, 'major')).toEqual({ targetMidi: 72, centsError: expect.closeTo(-40, 9) });
    expect(snapMidiToScale(59.6, 0, 'major')).toEqual({ targetMidi: 60, centsError: expect.closeTo(-40, 9) });
  });

  it('snaps correctly across the whole range of C major (octaves 1..8)', () => {
    for (let m = 24; m <= 96; m += 0.25) {
      const res = snapMidiToScale(m, 0, 'major');
      expect(isMidiInScale(res.targetMidi, 0, 'major'), `input ${m} -> ${res.targetMidi}`).toBe(true);
      expect(Number.isInteger(res.targetMidi)).toBe(true);
      expect(Number.isFinite(res.centsError)).toBe(true);
      expect(Math.abs(res.centsError)).toBeLessThanOrEqual(100 + 1e-9);
      expect(res.targetMidi + res.centsError / 100).toBeCloseTo(m, 9);
    }
  });

  it('is transposable to other major keys (D major, Eb major, F# major)', () => {
    // D major: closest note to 63.4 (between D=62 and E=64) is E4=64
    expect(snapMidiToScale(63.4, 2, 'major')).toEqual({ targetMidi: 64, centsError: expect.closeTo(-60, 9) });
    // D major: C#4 (61) is in scale
    expect(snapMidiToScale(61.1, 2, 'major')).toEqual({ targetMidi: 61, centsError: expect.closeTo(10, 9) });
    // F# major: F# G# A# B C# D# E#(=F). G natural (67.2) sits between F# (66) and G# (68).
    expect(snapMidiToScale(67.2, 6, 'major')).toEqual({ targetMidi: 68, centsError: expect.closeTo(-80, 9) });
    // E# (= F natural, 65) is a scale tone of F# major and stays put.
    expect(snapMidiToScale(65.15, 6, 'major')).toEqual({ targetMidi: 65, centsError: expect.closeTo(15, 9) });
    // F# major: C natural (72) is a half-step from B (71) and C# (73): tie → B
    expect(snapMidiToScale(72.0, 6, 'major')).toEqual({ targetMidi: 71, centsError: expect.closeTo(100, 9) });
    // Eb major: E natural (64) → tie between Eb (63) and F (65) → Eb
    expect(snapMidiToScale(64.0, 3, 'major')).toEqual({ targetMidi: 63, centsError: expect.closeTo(100, 9) });
  });

  it('handles very low and very high MIDI inputs (including negative values)', () => {
    expect(snapMidiToScale(0.4, 0, 'major')).toEqual({ targetMidi: 0, centsError: expect.closeTo(40, 9) });
    expect(snapMidiToScale(-0.2, 0, 'major')).toEqual({ targetMidi: 0, centsError: expect.closeTo(-20, 9) });
    expect(snapMidiToScale(-1.1, 0, 'major')).toEqual({ targetMidi: -1, centsError: expect.closeTo(-10, 9) });
    expect(snapMidiToScale(108.3, 0, 'major')).toEqual({ targetMidi: 108, centsError: expect.closeTo(30, 9) });
    expect(snapMidiToScale(127.0, 0, 'major')).toEqual({ targetMidi: 127, centsError: expect.closeTo(0, 9) });
  });
});

describe('snapMidiToScale — Minor', () => {
  it('leaves every note of A natural minor untouched', () => {
    for (const m of [57, 59, 60, 62, 64, 65, 67, 69, 71, 72]) {
      const res = snapMidiToScale(m, 9, 'minor');
      expect(res.targetMidi, `midi ${m}`).toBe(m);
      expect(res.centsError).toBeCloseTo(0, 12);
    }
  });

  it('snaps off-key notes in A natural minor', () => {
    // G#4 (68) is a semitone below A4 (69): snaps up
    expect(snapMidiToScale(68.2, 9, 'minor')).toEqual({ targetMidi: 69, centsError: expect.closeTo(-80, 9) });
    // C#4 (61) sits halfway between C4 (60) and D4 (62): 60.6 → C4, 61.4 → D4, 61.6 → D4
    expect(snapMidiToScale(60.6, 9, 'minor')).toEqual({ targetMidi: 60, centsError: expect.closeTo(60, 9) });
    expect(snapMidiToScale(61.0, 9, 'minor')).toEqual({ targetMidi: 60, centsError: expect.closeTo(100, 9) });
    expect(snapMidiToScale(61.4, 9, 'minor')).toEqual({ targetMidi: 62, centsError: expect.closeTo(-60, 9) });
    expect(snapMidiToScale(61.6, 9, 'minor')).toEqual({ targetMidi: 62, centsError: expect.closeTo(-40, 9) });
    // D#4 (63) ties between D4 (62) and E4 (64) → D4 (lower / earlier interval)
    expect(snapMidiToScale(63.0, 9, 'minor')).toEqual({ targetMidi: 62, centsError: expect.closeTo(100, 9) });
    // F#4 (66) sits between F4 (65) and G4 (67) — both in scale → tie → F4, +100 cents
    expect(snapMidiToScale(66.0, 9, 'minor')).toEqual({ targetMidi: 65, centsError: expect.closeTo(100, 9) });
    expect(snapMidiToScale(66.6, 9, 'minor')).toEqual({ targetMidi: 67, centsError: expect.closeTo(-40, 9) });
    // F natural (65.4) is a scale tone → stays on F4
    expect(snapMidiToScale(65.4, 9, 'minor')).toEqual({ targetMidi: 65, centsError: expect.closeTo(40, 9) });
  });

  it('handles minor keys with other roots (C minor, F# minor)', () => {
    // C minor: C D Eb F G Ab Bb — Eb4 (63) is in scale
    expect(snapMidiToScale(63.25, 0, 'minor')).toEqual({ targetMidi: 63, centsError: expect.closeTo(25, 9) });
    // E natural (64) in C minor → closest is Eb (63) or F (65): tie → Eb
    expect(snapMidiToScale(64.0, 0, 'minor')).toEqual({ targetMidi: 63, centsError: expect.closeTo(100, 9) });
    // F# minor: F# G# A B C# D E — E#/F natural (65) → tie between E (64) and F# (66) → E
    expect(snapMidiToScale(65.0, 6, 'minor')).toEqual({ targetMidi: 64, centsError: expect.closeTo(100, 9) });
    expect(snapMidiToScale(65.3, 6, 'minor')).toEqual({ targetMidi: 66, centsError: expect.closeTo(-70, 9) });
  });
});

describe('snapMidiToScale — Chromatic', () => {
  it('snaps every integer note to itself with zero error', () => {
    for (let m = 0; m <= 127; m++) {
      const res = snapMidiToScale(m, 0, 'chromatic');
      expect(res.targetMidi).toBe(m);
      expect(res.centsError).toBeCloseTo(0, 12);
    }
  });

  it('rounds fractional notes to the nearest semitone (ties round down to the lower note)', () => {
    expect(snapMidiToScale(60.49, 0, 'chromatic')).toEqual({ targetMidi: 60, centsError: expect.closeTo(49, 9) });
    expect(snapMidiToScale(60.5, 0, 'chromatic')).toEqual({ targetMidi: 60, centsError: expect.closeTo(50, 9) });
    expect(snapMidiToScale(60.51, 0, 'chromatic')).toEqual({ targetMidi: 61, centsError: expect.closeTo(-49, 9) });
    expect(snapMidiToScale(100.7, 0, 'chromatic')).toEqual({ targetMidi: 101, centsError: expect.closeTo(-30, 9) });
    expect(snapMidiToScale(61.2, 5, 'chromatic')).toEqual({ targetMidi: 61, centsError: expect.closeTo(20, 9) });
  });

  it('never reports more than 50 cents of error', () => {
    for (let m = 36; m <= 84; m += 0.05) {
      const res = snapMidiToScale(m, 7, 'chromatic');
      expect(Math.abs(res.centsError)).toBeLessThanOrEqual(50 + 1e-9);
      expect(isMidiInScale(res.targetMidi, 7, 'chromatic')).toBe(true);
    }
  });
});

describe('snapMidiToScale — Pentatonic', () => {
  it('snaps to C major pentatonic notes (C D E G A)', () => {
    for (const m of [60, 62, 64, 67, 69, 72]) {
      const res = snapMidiToScale(m, 0, 'pentatonicMajor');
      expect(res.targetMidi).toBe(m);
      expect(res.centsError).toBeCloseTo(0, 12);
    }
    // F (65) is not in C pentatonic: closer to E (64) than G (67)
    expect(snapMidiToScale(65.0, 0, 'pentatonicMajor')).toEqual({ targetMidi: 64, centsError: expect.closeTo(100, 9) });
    expect(snapMidiToScale(65.4, 0, 'pentatonicMajor')).toEqual({ targetMidi: 64, centsError: expect.closeTo(140, 9) });
    // Exact midpoint of the three-semitone E→G gap (65.5) ties → E, +150 cents
    expect(snapMidiToScale(65.5, 0, 'pentatonicMajor')).toEqual({ targetMidi: 64, centsError: expect.closeTo(150, 9) });
    expect(snapMidiToScale(66.0, 0, 'pentatonicMajor')).toEqual({ targetMidi: 67, centsError: expect.closeTo(-100, 9) });
    expect(snapMidiToScale(66.6, 0, 'pentatonicMajor')).toEqual({ targetMidi: 67, centsError: expect.closeTo(-40, 9) });
    // B (71) is not in C pentatonic: a semitone below C5 (72) vs two above A4 (69)
    expect(snapMidiToScale(71.0, 0, 'pentatonicMajor')).toEqual({ targetMidi: 72, centsError: expect.closeTo(-100, 9) });
    // F# (66) ties between E? no: E=64 (2 away) and G=67 (1 away) → G
    expect(snapMidiToScale(66.5, 0, 'pentatonicMajor')).toEqual({ targetMidi: 67, centsError: expect.closeTo(-50, 9) });
  });

  it('snaps to A minor pentatonic notes (A C D E G)', () => {
    for (const m of [57, 60, 62, 64, 67, 69, 72]) {
      const res = snapMidiToScale(m, 9, 'pentatonicMinor');
      expect(res.targetMidi).toBe(m);
      expect(res.centsError).toBeCloseTo(0, 12);
    }
    // C#4 (61) sits halfway between C (60) and D (62): 60.6 → C, 61.0 tie → C, 61.6 → D
    expect(snapMidiToScale(60.6, 9, 'pentatonicMinor')).toEqual({ targetMidi: 60, centsError: expect.closeTo(60, 9) });
    expect(snapMidiToScale(61.0, 9, 'pentatonicMinor')).toEqual({ targetMidi: 60, centsError: expect.closeTo(100, 9) });
    expect(snapMidiToScale(61.4, 9, 'pentatonicMinor')).toEqual({ targetMidi: 62, centsError: expect.closeTo(-60, 9) });
    expect(snapMidiToScale(61.6, 9, 'pentatonicMinor')).toEqual({ targetMidi: 62, centsError: expect.closeTo(-40, 9) });
    // F (65) → E (64) is 1 semitone away, G (67) is 2 away
    expect(snapMidiToScale(65.0, 9, 'pentatonicMinor')).toEqual({ targetMidi: 64, centsError: expect.closeTo(100, 9) });
    // Midpoint of E→G gap (65.5) → G is 1.5 semitones away and E is 1.5 away → tie → E
    expect(snapMidiToScale(65.5, 9, 'pentatonicMinor')).toEqual({ targetMidi: 64, centsError: expect.closeTo(150, 9) });
    // D#4 (63) ties between D (62) and E (64) → D
    expect(snapMidiToScale(63.0, 9, 'pentatonicMinor')).toEqual({ targetMidi: 62, centsError: expect.closeTo(100, 9) });
    // B4 (71) → A4 (69) is 2 away, C5 (72) is 1 away → C5
    expect(snapMidiToScale(71.0, 9, 'pentatonicMinor')).toEqual({ targetMidi: 72, centsError: expect.closeTo(-100, 9) });
  });

  it('keeps within the widest-gap error bound for every scale', () => {
    for (const scale of ALL_SCALES) {
      const bound = maxSnapDistanceSemitones(scale) * 100;
      for (const keyRoot of [0, 4, 9]) {
        for (let m = 48; m <= 72; m += 0.1) {
          const res = snapMidiToScale(m, keyRoot, scale);
          expect(Math.abs(res.centsError), `${scale} ${keyRoot} ${m}`).toBeLessThanOrEqual(bound + 1e-9);
        }
      }
    }
  });
});

// ---------------------------------------------------------------------------
// snapMidiToScale — invariants across every scale / key / octave
// ---------------------------------------------------------------------------

describe('snapMidiToScale — invariants', () => {
  it('always returns an integer scale note near the input, for every scale and key', () => {
    for (const scale of ALL_SCALES) {
      for (const keyRoot of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]) {
        for (let raw = 40; raw <= 80; raw += 0.37) {
          const res = snapMidiToScale(raw, keyRoot, scale);
          const label = `${scale} key ${keyRoot} input ${raw.toFixed(2)}`;
          expect(Number.isInteger(res.targetMidi), label).toBe(true);
          expect(isMidiInScale(res.targetMidi, keyRoot, scale), label).toBe(true);
          expect(res.targetMidi + res.centsError / 100, label).toBeCloseTo(raw, 9);
          expect(Math.abs(res.centsError), label).toBeLessThanOrEqual(
            maxSnapDistanceSemitones(scale) * 100 + 1e-9
          );
        }
      }
    }
  });

  it('reports positive cents error when sharp and negative when flat (detected − target)', () => {
    // Sharp: the sung note sits above the target → positive cents
    expect(snapMidiToScale(60.25, 0, 'major')).toEqual({ targetMidi: 60, centsError: expect.closeTo(25, 9) });
    expect(snapMidiToScale(62.1, 0, 'major')).toEqual({ targetMidi: 62, centsError: expect.closeTo(10, 9) });
    // Flat: the sung note sits below the target → negative cents
    expect(snapMidiToScale(61.75, 0, 'major').centsError).toBeLessThan(0);
    expect(snapMidiToScale(61.75, 0, 'major')).toEqual({ targetMidi: 62, centsError: expect.closeTo(-25, 9) });
    // C#4 is a semitone above C4 → sharp, +100 cents
    expect(snapMidiToScale(61, 0, 'major')).toEqual({ targetMidi: 60, centsError: expect.closeTo(100, 9) });
    // B natural (71) in C minor sits between Bb (70) and C5 (72): the tie → Bb, +100 cents
    expect(snapMidiToScale(71, 0, 'minor')).toEqual({ targetMidi: 70, centsError: expect.closeTo(100, 9) });
    // 71.6 is closer to C5 (72) → flat relative to the target, -40 cents
    expect(snapMidiToScale(71.6, 0, 'minor')).toEqual({ targetMidi: 72, centsError: expect.closeTo(-40, 9) });
  });

  it('is octave-periodic: shifting the input by 12 semitones shifts the target by 12', () => {
    for (const scale of ALL_SCALES) {
      for (const keyRoot of [0, 2, 9]) {
        for (let raw = 48; raw <= 72; raw += 0.45) {
          const low = snapMidiToScale(raw, keyRoot, scale);
          const high = snapMidiToScale(raw + 12, keyRoot, scale);
          expect(high.targetMidi, `${scale} ${keyRoot} ${raw}`).toBe(low.targetMidi + 12);
          expect(high.centsError).toBeCloseTo(low.centsError, 9);
        }
      }
    }
  });

  it('fixes every in-scale integer note with zero error', () => {
    for (const scale of ALL_SCALES) {
      for (const keyRoot of [0, 5, 9]) {
        for (let m = 36; m <= 84; m++) {
          if (!isMidiInScale(m, keyRoot, scale)) continue;
          const res = snapMidiToScale(m, keyRoot, scale);
          expect(res.targetMidi, `${scale} ${keyRoot} ${m}`).toBe(m);
          expect(Math.abs(res.centsError), `${scale} ${keyRoot} ${m}`).toBeLessThan(1e-9);
        }
      }
    }
  });

  it('is periodic in the key root modulo 12', () => {
    const direct = snapMidiToScale(66.3, 2, 'dorian');
    expect(snapMidiToScale(66.3, 14, 'dorian')).toEqual(direct);
    expect(snapMidiToScale(66.3, -10, 'dorian')).toEqual(direct);
  });
});

// ---------------------------------------------------------------------------
// formatKeyScale (small helper used by the studio UI)
// ---------------------------------------------------------------------------

describe('formatKeyScale', () => {
  it('formats key + scale short labels', () => {
    expect(formatKeyScale(0, 'major')).toBe('C Maj');
    expect(formatKeyScale(9, 'minor')).toBe('A Min');
    expect(formatKeyScale(2, 'pentatonicMajor')).toBe('D Maj Pent');
    expect(formatKeyScale(7, 'mixolydian')).toBe('G Mixo');
    expect(formatKeyScale(3, 'blues')).toBe('Eb Blues');
  });

  it('shows Chromatic regardless of root and normalises out-of-range roots', () => {
    expect(formatKeyScale(0, 'chromatic')).toBe('Chromatic');
    expect(formatKeyScale(7, 'chromatic')).toBe('Chromatic');
    expect(formatKeyScale(13, 'major')).toBe('C# Maj');
    expect(formatKeyScale(-3, 'minor')).toBe('A Min');
  });
});
