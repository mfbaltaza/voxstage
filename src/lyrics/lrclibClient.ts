import type { LrclibCandidate, LyricsDoc, TrackItem } from '../types';
import { parseLRC } from './lrcParser';
import type { ParsedLrc } from './lrcParser';

const LRCLIB_API_BASE = 'https://lrclib.net/api';
const LRCLIB_CLIENT_HEADER = 'VOXSTAGE/1.0';
const LRCLIB_TIMEOUT_MS = 10000;
const USER_OFFSET_LIMIT_MS = 15000;

export const LYRICS_STORAGE_PREFIX = 'voxstage:lyrics:';

export function lyricsStorageKey(videoId: string): string {
  return `${LYRICS_STORAGE_PREFIX}${videoId}`;
}

/* -------------------------------------------------------------------------- */
/*                                  Search                                    */
/* -------------------------------------------------------------------------- */

function normalizeCandidate(raw: unknown): LrclibCandidate | null {
  if (!raw || typeof raw !== 'object') return null;
  const data = raw as Record<string, unknown>;

  const id = typeof data.id === 'number' ? data.id : Number(data.id);
  if (!Number.isFinite(id)) return null;

  const trackName = typeof data.trackName === 'string' ? data.trackName : '';
  const artistName = typeof data.artistName === 'string' ? data.artistName : '';
  const durationRaw = typeof data.duration === 'number' ? data.duration : Number(data.duration);
  const duration = Number.isFinite(durationRaw) && durationRaw > 0 ? durationRaw : 0;

  return {
    id,
    trackName,
    artistName,
    albumName: typeof data.albumName === 'string' ? data.albumName : undefined,
    duration,
    instrumental: Boolean(data.instrumental),
    plainLyrics: typeof data.plainLyrics === 'string' ? data.plainLyrics : null,
    syncedLyrics: typeof data.syncedLyrics === 'string' ? data.syncedLyrics : null,
  };
}

async function fetchLrclibJson(url: string): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LRCLIB_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'Lrclib-Client': LRCLIB_CLIENT_HEADER,
      },
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`LRCLIB request failed (HTTP ${response.status})`);
    }
    return (await response.json()) as unknown;
  } catch (error) {
    if ((error as { name?: string } | null)?.name === 'AbortError') {
      throw new Error('LRCLIB request timed out. Check your connection and try again.');
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Search LRCLIB for lyrics candidates.
 * Sends `Lrclib-Client: VOXSTAGE/1.0` as requested by the LRCLIB API etiquette.
 */
export async function searchLrclib(query: {
  trackName?: string;
  artistName?: string;
  q?: string;
}): Promise<LrclibCandidate[]> {
  const q = typeof query?.q === 'string' ? query.q.trim() : '';
  const trackName = typeof query?.trackName === 'string' ? query.trackName.trim() : '';
  const artistName = typeof query?.artistName === 'string' ? query.artistName.trim() : '';

  const params = new URLSearchParams();
  if (q) {
    params.set('q', q);
  } else {
    if (trackName) params.set('track_name', trackName);
    if (artistName) params.set('artist_name', artistName);
  }
  if (Array.from(params.keys()).length === 0) return [];

  const payload = await fetchLrclibJson(`${LRCLIB_API_BASE}/search?${params.toString()}`);
  if (!Array.isArray(payload)) return [];

  const candidates: LrclibCandidate[] = [];
  for (const item of payload) {
    const candidate = normalizeCandidate(item);
    if (candidate) candidates.push(candidate);
  }
  return candidates;
}

/* -------------------------------------------------------------------------- */
/*                             Local persistence                              */
/* -------------------------------------------------------------------------- */

/** Persist a lyrics document to localStorage (fails silently when storage is unavailable). */
export function saveLyricsToStorage(doc: LyricsDoc): void {
  if (typeof window === 'undefined' || !doc || !doc.videoId) return;
  try {
    window.localStorage.setItem(lyricsStorageKey(doc.videoId), JSON.stringify(doc));
  } catch {
    // Storage full / disabled (private mode) — lyrics still live in the store.
  }
}

function sanitizeStoredDoc(raw: unknown, expectedVideoId: string): LyricsDoc | null {
  if (!raw || typeof raw !== 'object') return null;
  const data = raw as Record<string, unknown>;

  if (typeof data.videoId !== 'string' || data.videoId !== expectedVideoId) return null;
  const rawLrc = typeof data.rawLrc === 'string' ? data.rawLrc : '';
  const source =
    data.source === 'lrclib' || data.source === 'manual' || data.source === 'none'
      ? data.source
      : 'manual';

  const parsed = rawLrc ? parseLRC(rawLrc) : null;

  let lines: LyricsDoc['lines'] = [];
  if (Array.isArray(data.lines)) {
    lines = data.lines
      .map((line) => {
        if (!line || typeof line !== 'object') return null;
        const entry = line as Record<string, unknown>;
        const time = typeof entry.time === 'number' ? entry.time : Number(entry.time);
        if (!Number.isFinite(time) || time < 0) return null;
        return { time, text: typeof entry.text === 'string' ? entry.text : '' };
      })
      .filter((line): line is { time: number; text: string } => line !== null)
      .sort((a, b) => a.time - b.time);
  }
  // Recover timed lines if the stored array is missing or stale.
  if (parsed && parsed.lines.length > 0 && lines.length === 0) {
    lines = parsed.lines;
  }

  const toFiniteNumber = (value: unknown, fallback: number): number => {
    const n = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(n) ? n : fallback;
  };

  const userOffsetRaw = toFiniteNumber(data.userOffsetMs, 0);

  return {
    videoId: data.videoId,
    source,
    lrclibId:
      data.lrclibId !== undefined && Number.isFinite(Number(data.lrclibId))
        ? Number(data.lrclibId)
        : undefined,
    trackName: typeof data.trackName === 'string' ? data.trackName : undefined,
    artistName: typeof data.artistName === 'string' ? data.artistName : undefined,
    durationSec:
      data.durationSec !== undefined && Number.isFinite(Number(data.durationSec))
        ? Number(data.durationSec)
        : undefined,
    rawLrc,
    lines,
    plainLyrics: typeof data.plainLyrics === 'string' ? data.plainLyrics : null,
    lrcOffsetMs: toFiniteNumber(data.lrcOffsetMs, parsed?.lrcOffsetMs ?? 0),
    userOffsetMs: Math.max(-USER_OFFSET_LIMIT_MS, Math.min(USER_OFFSET_LIMIT_MS, userOffsetRaw)),
    skippedLineCount: toFiniteNumber(data.skippedLineCount, parsed?.skippedLineCount ?? 0),
  };
}

/** Read a previously cached / manually edited lyrics document, if any. */
export function loadLyricsFromStorage(videoId: string): LyricsDoc | null {
  if (typeof window === 'undefined' || !videoId) return null;
  try {
    const raw = window.localStorage.getItem(lyricsStorageKey(videoId));
    if (!raw) return null;
    return sanitizeStoredDoc(JSON.parse(raw) as unknown, videoId);
  } catch {
    return null;
  }
}

/* -------------------------------------------------------------------------- */
/*                          Best-match auto-selection                         */
/* -------------------------------------------------------------------------- */

interface SyncedCandidate {
  candidate: LrclibCandidate;
  parsed: ParsedLrc;
}

function pickBestSyncedCandidate(
  candidates: LrclibCandidate[],
  durationSec?: number
): SyncedCandidate | null {
  const usable: SyncedCandidate[] = [];
  for (const candidate of candidates) {
    if (!candidate.syncedLyrics) continue;
    const parsed = parseLRC(candidate.syncedLyrics);
    if (parsed.lines.length === 0) continue;
    usable.push({ candidate, parsed });
  }
  if (usable.length === 0) return null;

  const nonInstrumental = usable.filter((entry) => !entry.candidate.instrumental);
  const pool = nonInstrumental.length > 0 ? nonInstrumental : usable;

  // Without a known duration, keep LRCLIB's relevance order.
  if (typeof durationSec !== 'number' || !Number.isFinite(durationSec) || durationSec <= 0) {
    return pool[0];
  }

  let best = pool[0];
  let bestDelta = Infinity;
  for (const entry of pool) {
    const candidateDuration = entry.candidate.duration;
    const delta =
      candidateDuration > 0 ? Math.abs(candidateDuration - durationSec) : Infinity;
    if (delta < bestDelta) {
      bestDelta = delta;
      best = entry;
    }
  }
  return best;
}

const inFlightLyrics = new Map<string, Promise<LyricsDoc | null>>();

async function resolveBestLyricsForTrack(track: TrackItem): Promise<LyricsDoc | null> {
  const trackName = (track.lrclibQuery?.trackName ?? track.title ?? '').trim();
  const artistName = (track.lrclibQuery?.artistName ?? track.artist ?? '').trim();
  if (!trackName && !artistName) return null;

  const queries: { trackName?: string; artistName?: string; q?: string }[] = [];
  if (trackName && artistName) queries.push({ trackName, artistName });
  if (trackName) queries.push({ trackName });
  if (trackName && artistName) queries.push({ q: `${artistName} ${trackName}` });
  else if (artistName) queries.push({ q: artistName });

  const seenIds = new Set<number>();
  const candidates: LrclibCandidate[] = [];
  let succeededRequests = 0;
  let lastError: unknown = null;

  for (const query of queries) {
    try {
      const results = await searchLrclib(query);
      succeededRequests++;
      for (const candidate of results) {
        if (seenIds.has(candidate.id)) continue;
        seenIds.add(candidate.id);
        candidates.push(candidate);
      }
    } catch (error) {
      lastError = error;
    }
    // First productive query wins — stop burning requests once we have a synced match.
    if (pickBestSyncedCandidate(candidates, track.durationSec)) break;
  }

  const best = pickBestSyncedCandidate(candidates, track.durationSec);
  if (!best) {
    if (succeededRequests === 0 && lastError) throw lastError;
    return null;
  }

  const syncedLyrics = best.candidate.syncedLyrics ?? '';
  const doc: LyricsDoc = {
    videoId: track.videoId,
    source: 'lrclib',
    lrclibId: best.candidate.id,
    trackName: best.candidate.trackName || trackName,
    artistName: best.candidate.artistName || artistName,
    durationSec:
      best.candidate.duration > 0 ? best.candidate.duration : track.durationSec,
    rawLrc: syncedLyrics,
    lines: best.parsed.lines,
    plainLyrics: best.candidate.plainLyrics ?? null,
    lrcOffsetMs: best.parsed.lrcOffsetMs,
    userOffsetMs: 0,
    skippedLineCount: best.parsed.skippedLineCount,
  };

  saveLyricsToStorage(doc);
  return doc;
}

/**
 * Resolve the best synced lyrics for a track.
 *
 * 1. Returns the cached / manually saved document from localStorage if present.
 * 2. Otherwise queries LRCLIB, prefers candidates with synced lyrics and the
 *    closest duration (when the track duration is known), parses the LRC and
 *    caches the result under `voxstage:lyrics:${videoId}`.
 *
 * Resolves `null` when no synced lyrics exist; rejects only on network failure.
 */
export function fetchBestLyricsForTrack(track: TrackItem): Promise<LyricsDoc | null> {
  if (!track || typeof track.videoId !== 'string' || !track.videoId) {
    return Promise.resolve(null);
  }
  const videoId = track.videoId;

  const cached = loadLyricsFromStorage(videoId);
  if (cached) return Promise.resolve(cached);

  const existing = inFlightLyrics.get(videoId);
  if (existing) return existing;

  let request: Promise<LyricsDoc | null>;
  request = resolveBestLyricsForTrack(track).finally(() => {
    if (inFlightLyrics.get(videoId) === request) {
      inFlightLyrics.delete(videoId);
    }
  });
  inFlightLyrics.set(videoId, request);
  return request;
}
