import { describe, expect, it } from 'vitest';
import type { LrcLine } from '../types';
import { findActiveLyricIndex, parseLRC } from './lrcParser';

describe('parseLRC', () => {
  it('parses basic timestamped lines and sorts them by time', () => {
    const result = parseLRC(
      ['[00:20.00]Second line', '[00:05.50]First line', '[00:12.34]Middle line'].join('\n')
    );
    expect(result.lines).toEqual([
      { time: 5.5, text: 'First line' },
      { time: 12.34, text: 'Middle line' },
      { time: 20, text: 'Second line' },
    ]);
    expect(result.lrcOffsetMs).toBe(0);
    expect(result.skippedLineCount).toBe(0);
  });

  it('returns an empty result for empty or missing input', () => {
    expect(parseLRC('')).toEqual({ lines: [], lrcOffsetMs: 0, skippedLineCount: 0 });
    expect(parseLRC(undefined as unknown as string)).toEqual({
      lines: [],
      lrcOffsetMs: 0,
      skippedLineCount: 0,
    });
  });

  it('strips a UTF-8 BOM and handles CRLF / CR line endings', () => {
    const crlf = '\uFEFF[00:01.00]Line one\r\n[00:02.50]Line two\r\n';
    expect(parseLRC(crlf).lines).toEqual([
      { time: 1, text: 'Line one' },
      { time: 2.5, text: 'Line two' },
    ]);

    const cr = '[00:01.00]Line one\r[00:02.50]Line two';
    expect(parseLRC(cr).lines).toEqual([
      { time: 1, text: 'Line one' },
      { time: 2.5, text: 'Line two' },
    ]);
  });

  it.each([
    ['[00:12.5]', 12.5],
    ['[00:12.50]', 12.5],
    ['[00:12.500]', 12.5],
    ['[00:12.05]', 12.05],
    ['[00:12.005]', 12.005],
    ['[00:12]', 12],
    ['[00:12:50]', 12.5],
    ['[01:02.34]', 62.34],
    ['[123:45.67]', 7425.67],
    ['[0:05.00]', 5],
  ])('parses timestamp format %s', (timestamp, expectedTime) => {
    const result = parseLRC(`${timestamp}Hello`);
    expect(result.lines).toHaveLength(1);
    expect(result.lines[0].time).toBe(expectedTime);
    expect(result.lines[0].text).toBe('Hello');
  });

  it('handles multiple timestamps on a single line', () => {
    const result = parseLRC(
      ['[00:12.34][01:02.50]Chorus line', '[00:30.00]Verse line'].join('\n')
    );
    expect(result.lines).toEqual([
      { time: 12.34, text: 'Chorus line' },
      { time: 30, text: 'Verse line' },
      { time: 62.5, text: 'Chorus line' },
    ]);
  });

  it('supports three or more timestamps before the same text', () => {
    const result = parseLRC('[00:01.00][00:02.00][00:03.00]Again');
    expect(result.lines.map((l) => l.time)).toEqual([1, 2, 3]);
    expect(result.lines.every((l) => l.text === 'Again')).toBe(true);
  });

  it('strips inline enhanced-LRC word timestamps cleanly', () => {
    const result = parseLRC(
      [
        '[00:12.00]<00:12.00>Hello <00:12.40>world <00:12.90>tonight',
        '[00:20.00]<00:20.00>Hel<00:20.30>lo',
        '[00:30.00] <00:30.00> Spaced <00:30.50> out ',
      ].join('\n')
    );
    expect(result.lines).toEqual([
      { time: 12, text: 'Hello world tonight' },
      { time: 20, text: 'Hello' },
      { time: 30, text: 'Spaced out' },
    ]);
  });

  it('handles inline word tags with three-digit fractions and no fraction', () => {
    const result = parseLRC('[00:05.00]<00:05.000>One <00:06>two <00:07.5>three');
    expect(result.lines[0].text).toBe('One two three');
  });

  it('applies a positive [offset] by shifting lyric times earlier', () => {
    const result = parseLRC(['[offset:+500]', '[00:10.00]Line', '[00:04.00]Early'].join('\n'));
    expect(result.lrcOffsetMs).toBe(500);
    expect(result.lines).toEqual([
      { time: 3.5, text: 'Early' },
      { time: 9.5, text: 'Line' },
    ]);
    // The offset tag itself is never emitted as a lyric line.
    expect(result.skippedLineCount).toBe(0);
  });

  it('applies a negative [offset] by shifting lyric times later', () => {
    const result = parseLRC(['[offset:-250]', '[00:10.00]Line'].join('\n'));
    expect(result.lrcOffsetMs).toBe(-250);
    expect(result.lines).toEqual([{ time: 10.25, text: 'Line' }]);
  });

  it('parses offset tags with spaces, no sign and mixed case, using the last one', () => {
    expect(parseLRC('[Offset: 1000]\n[00:10.00]A').lrcOffsetMs).toBe(1000);
    expect(parseLRC('[offset:+1200]\n[00:10.00]A').lrcOffsetMs).toBe(1200);
    expect(parseLRC('[offset:-300]\n[offset: 700]\n[00:10.00]A')).toMatchObject({
      lrcOffsetMs: 700,
      lines: [{ time: 9.3, text: 'A' }],
    });
    expect(parseLRC('[00:10.00][offset:+500]A')).toMatchObject({
      lrcOffsetMs: 500,
      lines: [{ time: 9.5, text: 'A' }],
    });
  });

  it('never produces negative timestamps after offset normalization', () => {
    const result = parseLRC('[offset:+2000]\n[00:01.00]Clamped\n[00:03.00]Kept');
    expect(result.lines).toEqual([
      { time: 0, text: 'Clamped' },
      { time: 1, text: 'Kept' },
    ]);
  });

  it('ignores metadata tags and blank lines without counting them as skipped', () => {
    const lrc = [
      '[ar:Queen]',
      '[ti:Bohemian Rhapsody]',
      '[al:A Night at the Opera]',
      '[by:LRC Author]',
      '[length:05:55]',
      '[re:LRCLIB]',
      '[ve:1]',
      '',
      '   ',
      '[00:01.00]Is this the real life?',
    ].join('\n');
    const result = parseLRC(lrc);
    expect(result.lines).toEqual([{ time: 1, text: 'Is this the real life?' }]);
    expect(result.skippedLineCount).toBe(0);
  });

  it('parses a timestamped line that is preceded by a metadata tag', () => {
    const result = parseLRC('[ar:Queen] [00:01.00]Mixed line');
    expect(result.lines).toEqual([{ time: 1, text: 'Mixed line' }]);
    expect(result.skippedLineCount).toBe(0);
  });

  it('counts untimed plain-text lines as skipped but keeps valid timed lines', () => {
    const lrc = [
      'Queen - Bohemian Rhapsody',
      'Is this the real life?',
      '[00:01.00]Is this just fantasy?',
      'Caught in a landslide,',
      '[00:05.50]No escape from reality',
    ].join('\n');
    const result = parseLRC(lrc);
    expect(result.lines).toEqual([
      { time: 1, text: 'Is this just fantasy?' },
      { time: 5.5, text: 'No escape from reality' },
    ]);
    expect(result.skippedLineCount).toBe(3);
  });

  it('counts malformed timestamps as skipped lines', () => {
    const result = parseLRC(['[00:xx.00]Broken', '[aa:bb]Also broken', '[00:05.00]Good'].join('\n'));
    expect(result.lines).toEqual([{ time: 5, text: 'Good' }]);
    expect(result.skippedLineCount).toBe(2);
  });

  it('keeps timed lines with empty text (instrumental markers) and trims whitespace', () => {
    const result = parseLRC(
      ['[00:00.00]', '[00:05.00]   Padded   text   ', '[00:10.00]', '[00:15.00]End'].join('\n')
    );
    expect(result.lines).toEqual([
      { time: 0, text: '' },
      { time: 5, text: 'Padded text' },
      { time: 10, text: '' },
      { time: 15, text: 'End' },
    ]);
    expect(result.skippedLineCount).toBe(0);
  });

  it('preserves original order for lines sharing the same timestamp', () => {
    const result = parseLRC(
      ['[00:05.00]Line A', '[00:02.00]First', '[00:05.00]Line B', '[00:05.00]Line C'].join('\n')
    );
    expect(result.lines.map((l) => l.text)).toEqual(['First', 'Line A', 'Line B', 'Line C']);
  });

  it('rounds normalized times to millisecond precision', () => {
    const result = parseLRC('[offset:+333]\n[00:10.123]Precise\n[00:10.999]Second');
    expect(result.lines).toEqual([
      { time: 9.79, text: 'Precise' },
      { time: 10.666, text: 'Second' },
    ]);
  });

  it('ignores inline square brackets inside lyric text', () => {
    const result = parseLRC('[00:03.00]She cries [oh no] in the dark');
    expect(result.lines).toEqual([{ time: 3, text: 'She cries [oh no] in the dark' }]);
  });

  it('parses a realistic LRCLIB-style document', () => {
    const lrc = [
      '\uFEFF[00:00.00] ',
      '[00:12.34]Is this the real life?',
      '[00:16.50]Is this just fantasy?',
      '[00:20.72][02:15.10]Caught in a landslide',
      '[00:24.90]No escape from reality',
      '[00:30.12]<00:30.12>Open <00:30.45>your <00:30.70>eyes',
      '[offset:0]',
    ].join('\r\n');

    const result = parseLRC(lrc);
    expect(result.lines).toEqual([
      { time: 0, text: '' },
      { time: 12.34, text: 'Is this the real life?' },
      { time: 16.5, text: 'Is this just fantasy?' },
      { time: 20.72, text: 'Caught in a landslide' },
      { time: 24.9, text: 'No escape from reality' },
      { time: 30.12, text: 'Open your eyes' },
      { time: 135.1, text: 'Caught in a landslide' },
    ]);
    expect(result.skippedLineCount).toBe(0);
    expect(result.lrcOffsetMs).toBe(0);
  });
});

describe('findActiveLyricIndex', () => {
  const lines: LrcLine[] = [
    { time: 0, text: 'zero' },
    { time: 5, text: 'five' },
    { time: 10, text: 'ten' },
    { time: 15, text: 'fifteen' },
    { time: 20, text: 'twenty' },
    { time: 30, text: 'thirty' },
  ];

  it('returns -1 for an empty or missing list', () => {
    expect(findActiveLyricIndex([], 10)).toBe(-1);
    expect(findActiveLyricIndex(undefined as unknown as LrcLine[], 10)).toBe(-1);
  });

  it('returns -1 before the first line starts', () => {
    expect(findActiveLyricIndex(lines, -3)).toBe(-1);
    expect(findActiveLyricIndex([{ time: 5, text: 'later' }], 4.999)).toBe(-1);
  });

  it('returns the exact line at its timestamp', () => {
    expect(findActiveLyricIndex(lines, 0)).toBe(0);
    expect(findActiveLyricIndex(lines, 5)).toBe(1);
    expect(findActiveLyricIndex(lines, 10)).toBe(2);
    expect(findActiveLyricIndex(lines, 30)).toBe(5);
  });

  it('returns the most recent line strictly between timestamps', () => {
    expect(findActiveLyricIndex(lines, 0.5)).toBe(0);
    expect(findActiveLyricIndex(lines, 4.999)).toBe(0);
    expect(findActiveLyricIndex(lines, 5.001)).toBe(1);
    expect(findActiveLyricIndex(lines, 12.5)).toBe(2);
    expect(findActiveLyricIndex(lines, 29.99)).toBe(4);
  });

  it('keeps the last line active after the end of the song', () => {
    expect(findActiveLyricIndex(lines, 100)).toBe(5);
    expect(findActiveLyricIndex(lines, 1_000_000)).toBe(5);
  });

  it('pulls lyric activation earlier for positive user offsets', () => {
    // +500ms is added to the playback clock, so the 10s line is active from 9.5s.
    expect(findActiveLyricIndex(lines, 9.49, 500)).toBe(1);
    expect(findActiveLyricIndex(lines, 9.5, 500)).toBe(2);
    expect(findActiveLyricIndex(lines, 9.8, 500)).toBe(2);
    expect(findActiveLyricIndex(lines, 10.0, 500)).toBe(2);
  });

  it('pushes lyric activation later for negative user offsets', () => {
    // -500ms is subtracted from the playback clock, so the 10s line waits until 10.5s.
    expect(findActiveLyricIndex(lines, 9.8, -500)).toBe(1);
    expect(findActiveLyricIndex(lines, 10.0, -500)).toBe(1);
    expect(findActiveLyricIndex(lines, 10.49, -500)).toBe(1);
    expect(findActiveLyricIndex(lines, 10.5, -500)).toBe(2);
  });

  it('handles large offsets at both ends of the song', () => {
    // Effective time = videoTimeSec + userOffsetMs / 1000.
    expect(findActiveLyricIndex(lines, 2, 5000)).toBe(1); // effective 7s
    expect(findActiveLyricIndex(lines, 2, 30000)).toBe(5); // effective 32s
    expect(findActiveLyricIndex(lines, 2, -2500)).toBe(-1); // effective -0.5s
    expect(findActiveLyricIndex(lines, 2, -5000)).toBe(-1); // effective -3s
  });

  it('matches the lyrics overlay convention: active when line.time <= time + offset', () => {
    for (const time of [0, 4.2, 5, 9.7, 12.5, 20, 29.99, 45]) {
      for (const offset of [-1200, -100, 0, 100, 1200]) {
        const expected = findActiveLyricIndex(lines, time + offset / 1000, 0);
        expect(findActiveLyricIndex(lines, time, offset)).toBe(expected);
      }
    }
  });

  it('returns the last of duplicate timestamps', () => {
    const dup: LrcLine[] = [
      { time: 1, text: 'a' },
      { time: 5, text: 'b' },
      { time: 5, text: 'c' },
      { time: 9, text: 'd' },
    ];
    expect(findActiveLyricIndex(dup, 4.99)).toBe(0);
    expect(findActiveLyricIndex(dup, 5)).toBe(2);
    expect(findActiveLyricIndex(dup, 8.99)).toBe(2);
  });

  it('works on large lists (binary search sanity check)', () => {
    const many: LrcLine[] = Array.from({ length: 5000 }, (_, i) => ({
      time: i * 0.5,
      text: `line ${i}`,
    }));
    expect(findActiveLyricIndex(many, 0)).toBe(0);
    expect(findActiveLyricIndex(many, 1234.6)).toBe(2469);
    expect(findActiveLyricIndex(many, 2499.5)).toBe(4999);
    expect(findActiveLyricIndex(many, 5000)).toBe(4999);
  });

  it('treats non-finite inputs defensively', () => {
    expect(findActiveLyricIndex(lines, Number.NaN)).toBe(0);
    expect(findActiveLyricIndex(lines, 10, Number.NaN)).toBe(2);
    expect(findActiveLyricIndex(lines, Number.POSITIVE_INFINITY)).toBe(5);
    expect(findActiveLyricIndex(lines, Number.NEGATIVE_INFINITY)).toBe(-1);
  });
});
