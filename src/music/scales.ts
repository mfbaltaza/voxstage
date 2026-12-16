import type { NoteName, ScaleId } from '../types';

export const NOTE_NAMES: readonly NoteName[] = [
  'C',
  'C#',
  'D',
  'Eb',
  'E',
  'F',
  'F#',
  'G',
  'Ab',
  'A',
  'Bb',
  'B',
] as const;

export const SCALE_DEFINITIONS: Record<
  ScaleId,
  { label: string; shortLabel: string; intervals: readonly number[] }
> = {
  chromatic: {
    label: 'Chromatic (All Notes)',
    shortLabel: 'Chrom',
    intervals: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  },
  major: {
    label: 'Major',
    shortLabel: 'Maj',
    intervals: [0, 2, 4, 5, 7, 9, 11],
  },
  minor: {
    label: 'Natural Minor',
    shortLabel: 'Min',
    intervals: [0, 2, 3, 5, 7, 8, 10],
  },
  pentatonicMajor: {
    label: 'Major Pentatonic',
    shortLabel: 'Maj Pent',
    intervals: [0, 2, 4, 7, 9],
  },
  pentatonicMinor: {
    label: 'Minor Pentatonic',
    shortLabel: 'Min Pent',
    intervals: [0, 3, 5, 7, 10],
  },
  blues: {
    label: 'Blues',
    shortLabel: 'Blues',
    intervals: [0, 3, 5, 6, 7, 10],
  },
  dorian: {
    label: 'Dorian',
    shortLabel: 'Dorian',
    intervals: [0, 2, 3, 5, 7, 9, 10],
  },
  mixolydian: {
    label: 'Mixolydian',
    shortLabel: 'Mixo',
    intervals: [0, 2, 4, 5, 7, 9, 10],
  },
};

export function hzToMidi(hz: number): number {
  if (hz <= 0 || !Number.isFinite(hz)) return 0;
  return 69 + 12 * Math.log2(hz / 440);
}

export function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function midiToNoteName(midi: number): string {
  const rounded = Math.round(midi);
  const note = NOTE_NAMES[((rounded % 12) + 12) % 12];
  const octave = Math.floor(rounded / 12) - 1;
  return `${note}${octave}`;
}

export function isMidiInScale(
  midiInt: number,
  keyRoot: number,
  scale: ScaleId
): boolean {
  const pc = (((midiInt - keyRoot) % 12) + 12) % 12;
  return SCALE_DEFINITIONS[scale].intervals.includes(pc);
}

export function snapMidiToScale(
  midiFloat: number,
  keyRoot: number,
  scale: ScaleId
): { targetMidi: number; centsError: number } {
  const intervals = SCALE_DEFINITIONS[scale].intervals;
  const baseOctave = Math.floor((midiFloat - keyRoot) / 12);

  let bestMidi = Math.round(midiFloat);
  let bestDist = Infinity;

  for (let oct = baseOctave - 1; oct <= baseOctave + 1; oct++) {
    for (const iv of intervals) {
      const candidate = oct * 12 + keyRoot + iv;
      const dist = Math.abs(midiFloat - candidate);
      if (dist < bestDist) {
        bestDist = dist;
        bestMidi = candidate;
      }
    }
  }

  const centsError = (midiFloat - bestMidi) * 100;
  return { targetMidi: bestMidi, centsError };
}

export function formatKeyScale(keyRoot: number, scale: ScaleId): string {
  const rootName = NOTE_NAMES[((keyRoot % 12) + 12) % 12];
  if (scale === 'chromatic') return 'Chromatic';
  return `${rootName} ${SCALE_DEFINITIONS[scale].shortLabel}`;
}
