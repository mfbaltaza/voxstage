import type { LrcLine } from '../types';

export interface ParsedLrc {
  /** Timed lyric lines sorted ascending by normalized time (seconds). */
  lines: LrcLine[];
  /** Global `[offset:...]` value from the LRC file, in milliseconds. */
  lrcOffsetMs: number;
  /** Count of non-empty lines that carried no usable timestamp. */
  skippedLineCount: number;
}

/**
 * `[offset:+/-ms]` — may appear anywhere on its own line, case-insensitive.
 * Per the LRC spec a positive offset shifts lyrics earlier in time.
 */
const OFFSET_TAG_PATTERN = /\[offset:\s*([+-]?\d+)\s*\]/i;

/** Leading timestamps: `[mm:ss]`, `[mm:ss.xx]`, `[mm:ss.xxx]`, `[mm:ss:xx]`. */
const LEADING_TIME_TAG_PATTERN = /^\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/;

/** Leading metadata tags like `[ar:...]`, `[ti:...]`, `[by:...]`, `[offset:...]`. */
const LEADING_META_TAG_PATTERN = /^\[[a-zA-Z#][^\[\]]*\]/;

/** Enhanced-LRC inline word timestamps: `<mm:ss.xx>`. */
const INLINE_WORD_TAG_PATTERN = /<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g;

function fractionToMs(fraction: string | undefined): number {
  if (!fraction) return 0;
  // ".5" -> 500ms, ".50" -> 500ms, ".500" -> 500ms, ".05" -> 50ms
  return Number.parseInt(fraction.padEnd(3, '0'), 10);
}

function roundMs(seconds: number): number {
  return Math.round(seconds * 1000) / 1000;
}

/**
 * Parse an LRC document into timed lines.
 *
 * Supports BOM, CRLF line endings, `[offset:+/-ms]`, multiple timestamps on a
 * single line (`[00:12.34][01:02.50]Text`), enhanced-LRC inline word timestamps
 * (`<00:12.34>Hello <00:12.80>world`), metadata tags and out-of-order lines.
 */
export function parseLRC(rawLrc: string): ParsedLrc {
  if (typeof rawLrc !== 'string' || rawLrc.length === 0) {
    return { lines: [], lrcOffsetMs: 0, skippedLineCount: 0 };
  }

  const normalized = rawLrc.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const rawLines = normalized.split('\n');

  // Pass 1: find the global offset (last one wins).
  let lrcOffsetMs = 0;
  for (const rawLine of rawLines) {
    const offsetMatch = OFFSET_TAG_PATTERN.exec(rawLine);
    if (offsetMatch) {
      const parsedOffset = Number.parseInt(offsetMatch[1], 10);
      if (Number.isFinite(parsedOffset)) lrcOffsetMs = parsedOffset;
    }
  }
  const offsetSec = lrcOffsetMs / 1000;

  // Pass 2: parse timed lines.
  const lines: LrcLine[] = [];
  let skippedLineCount = 0;

  for (const rawLine of rawLines) {
    let rest = rawLine.trim();
    if (!rest) continue;

    // Strip leading metadata tags (e.g. "[ar:Queen]") so mixed lines still parse.
    let hadLeadingMeta = false;
    let metaMatch: RegExpExecArray | null;
    while ((metaMatch = LEADING_META_TAG_PATTERN.exec(rest)) !== null) {
      hadLeadingMeta = true;
      rest = rest.slice(metaMatch[0].length).trimStart();
    }

    // Collect every leading timestamp on this line. Offset tags may be
    // interleaved with timestamps (e.g. "[00:10.00][offset:+500]Text").
    const rawTimes: number[] = [];
    while (rest) {
      const timeMatch = LEADING_TIME_TAG_PATTERN.exec(rest);
      if (timeMatch) {
        const minutes = Number.parseInt(timeMatch[1], 10);
        const seconds = Number.parseInt(timeMatch[2], 10);
        const millis = fractionToMs(timeMatch[3]);
        rawTimes.push(minutes * 60 + seconds + millis / 1000);
        rest = rest.slice(timeMatch[0].length);
        continue;
      }
      const offsetAtStart = /^\[offset:[^\]]*\]/i.exec(rest);
      if (offsetAtStart) {
        rest = rest.slice(offsetAtStart[0].length);
        continue;
      }
      break;
    }

    if (rawTimes.length === 0) {
      // Metadata-only lines are expected; anything else is unparseable junk.
      if (!(hadLeadingMeta && rest.trim() === '')) {
        skippedLineCount++;
      }
      continue;
    }

    // Strip inline word timestamps / stray offset tags and collapse whitespace.
    const text = rest
      .replace(INLINE_WORD_TAG_PATTERN, '')
      .replace(new RegExp(OFFSET_TAG_PATTERN.source, 'gi'), '')
      .replace(/\s+/g, ' ')
      .trim();

    for (const rawTime of rawTimes) {
      const normalizedTime = Math.max(0, roundMs(rawTime - offsetSec));
      lines.push({ time: normalizedTime, text });
    }
  }

  // Stable sort keeps the original order for identical timestamps.
  lines.sort((a, b) => a.time - b.time);

  return { lines, lrcOffsetMs, skippedLineCount };
}

/**
 * Find the index of the lyric line active at `videoTimeSec` using binary search.
 *
 * `userOffsetMs` is added to the playback clock before the lookup (the same
 * convention as the lyrics overlay): positive values pull lyric activation
 * earlier (lyrics appear sooner), negative values push it later.
 *
 * Returns `-1` when playback is before the first line (or the list is empty).
 */
export function findActiveLyricIndex(
  lines: LrcLine[],
  videoTimeSec: number,
  userOffsetMs = 0
): number {
  if (!Array.isArray(lines) || lines.length === 0) return -1;

  // NaN falls back to the start of the track; infinities behave naturally in
  // the binary search (before the first line / after the last line).
  const safeTime = Number.isNaN(videoTimeSec) ? 0 : videoTimeSec;
  const safeOffsetSec = Number.isFinite(userOffsetMs) ? userOffsetMs / 1000 : 0;
  const effectiveTime = safeTime + safeOffsetSec;

  let low = 0;
  let high = lines.length - 1;
  let activeIndex = -1;

  while (low <= high) {
    const mid = (low + high) >>> 1;
    if (lines[mid].time <= effectiveTime) {
      activeIndex = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  return activeIndex;
}
