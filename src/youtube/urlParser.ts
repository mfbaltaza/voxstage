/**
 * YouTube URL / title helpers for VOXSTAGE.
 *
 * Handles every common way a singer might paste a karaoke video:
 *   - https://www.youtube.com/watch?v=VIDEOID
 *   - https://music.youtube.com/watch?v=VIDEOID&list=...
 *   - https://youtu.be/VIDEOID?si=...
 *   - https://www.youtube.com/shorts/VIDEOID
 *   - https://www.youtube.com/embed/VIDEOID
 *   - https://www.youtube.com/live/VIDEOID
 *   - a raw 11-character video ID
 */

const VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

/** Path segments that look like IDs (11 chars) but are not videos. */
const RESERVED_PATH_SEGMENTS = new Set([
  'videoseries',
  'playlist',
  'results',
  'feed',
  'channel',
  'watch',
  'embed',
]);

const YOUTU_BE_HOSTS = new Set(['youtu.be', 'www.youtu.be']);

function isYouTubeHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (YOUTU_BE_HOSTS.has(host)) return true;
  if (host === 'youtube.com' || host.endsWith('.youtube.com')) return true;
  if (host === 'youtube-nocookie.com' || host.endsWith('.youtube-nocookie.com')) {
    return true;
  }
  return false;
}

function isValidVideoId(value: string | null | undefined): boolean {
  if (!value) return false;
  const id = value.trim();
  return VIDEO_ID_PATTERN.test(id) && !RESERVED_PATH_SEGMENTS.has(id.toLowerCase());
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Extract an 11-character YouTube video ID from a URL or raw ID.
 * Returns `null` when the input does not contain a valid video ID.
 */
export function extractYouTubeVideoId(input: string): string | null {
  if (typeof input !== 'string') return null;

  let trimmed = input.trim();
  // Strip wrapping quotes / angle brackets that often come along with pasted links.
  trimmed = trimmed.replace(/^[<"'\s]+|[>"'\s]+$/g, '');
  if (!trimmed) return null;

  // Raw video ID.
  if (isValidVideoId(trimmed)) return trimmed;

  // Normalize scheme-less URLs such as "youtube.com/watch?v=..." or "youtu.be/...".
  let candidate = trimmed;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate)) {
    if (/^(?:www\.|m\.|music\.)?(?:youtube\.com|youtu\.be|youtube-nocookie\.com)\//i.test(candidate)) {
      candidate = `https://${candidate}`;
    } else if (/^(?:www\.|m\.)?youtu\.be\//i.test(candidate)) {
      candidate = `https://${candidate}`;
    } else if (candidate.startsWith('//')) {
      candidate = `https:${candidate}`;
    } else {
      return null;
    }
  }

  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return null;
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (!isYouTubeHost(url.hostname)) return null;

  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  const segments = url.pathname
    .split('/')
    .filter(Boolean)
    .map((segment) => safeDecode(segment));

  let videoId: string | null = null;

  if (YOUTU_BE_HOSTS.has(host)) {
    // https://youtu.be/VIDEOID?si=...
    videoId = segments[0] ?? null;
  } else if (segments[0] === 'watch') {
    // https://www.youtube.com/watch?v=VIDEOID
    videoId = url.searchParams.get('v');
    if (!videoId && segments.length > 1) {
      // Rare "/watch/VIDEOID" form.
      videoId = segments[1];
    }
  } else if (
    segments[0] === 'shorts' ||
    segments[0] === 'embed' ||
    segments[0] === 'live' ||
    segments[0] === 'v' ||
    segments[0] === 'e'
  ) {
    // https://www.youtube.com/shorts/VIDEOID, /embed/VIDEOID, /live/VIDEOID
    videoId = segments[1] ?? null;
  }

  if (!videoId) return null;
  const normalized = videoId.trim();
  return isValidVideoId(normalized) ? normalized : null;
}

/* -------------------------------------------------------------------------- */
/*                              Title cleaning                                */
/* -------------------------------------------------------------------------- */

const HTML_ENTITY_MAP: Record<string, string> = {
  '&#39;': "'",
  '&apos;': "'",
  '&quot;': '"',
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&nbsp;': ' ',
};

function decodeHtmlEntities(text: string): string {
  return text.replace(/&(?:#39|amp|quot|apos|lt|gt|nbsp);/gi, (entity) => {
    return HTML_ENTITY_MAP[entity.toLowerCase()] ?? entity;
  });
}

/**
 * Keywords that mark a bracketed segment as karaoke / promo noise.
 * If a `(...)`, `[...]`, `{...}` or `【...】` group contains any of these,
 * the whole group is removed from the title.
 */
const BRACKET_NOISE_PATTERN =
  /\b(?:karaoke|instrumental|official|lyric|lyrics|audio|video|visuali[sz]er|hd|hq|uhd|4k|8k|1080p|720p|480p|mv|m\/v|remaster(?:ed)?|live|cover|sing[\s-]?along|backing\s+track|no\s+vocals|without\s+vocals|in\s+the\s+style\s+of|originally\s+performed(?:\s+by)?|made\s+famous(?:\s+by)?|tribute|performance\s+track|version|full\s+video|full\s+song|high\s+quality|with\s+lyrics|on[\s-]?screen\s+lyrics|sing\s*king|zoom|stingray|party\s+tyme|pocket\s+karaoke|cc\s+karaoke)\b/i;

/** Un-bracketed karaoke channel brands and promo phrases. */
const BARE_NOISE_PATTERN =
  /\b(?:zoom\s+karaoke|stingray\s+karaoke|sing\s*king(?:\s+karaoke)?|the\s+karaoke\s+channel|karaoke\s+version|karaoke\s+hits|party\s+tyme(?:\s+karaoke)?|pocket\s+karaoke|cc\s+karaoke|karaoke|instrumental\s+version|instrumental|official\s+music\s+video|official\s+lyric\s+video|official\s+video|lyric\s+video|lyrics|high\s+quality|hd|hq|uhd|4k|8k|1080p|720p|480p|mv|m\/v)\b/gi;

/** Parenthetical tags that describe a version, not an artist. */
const NON_ARTIST_TAG_PATTERN =
  /\b(?:acoustic|unplugged|live|remix|remixed|edit|mix|demo|mono|stereo|extended|radio|original|album|single|soundtrack|nightcore|sped\s*up|slowed|reverb|bass\s*boosted|8d|loop|piano|guitar|orchestral|instrumental|karaoke|cover|version|remaster(?:ed)?|feat|ft|from|full|short|clip|official|video|audio|lyric|lyrics|hd|hq|4k)\b/i;

const BRACKET_GROUP_PATTERN = /[\(\[\{【][^()\[\]{}【】]*[\)\]\}】]/g;
const LEADING_JUNK_PATTERN = /^[\s\-–—|•:·~,]+/;
const TRAILING_JUNK_PATTERN = /[\s\-–—|•:·~,]+$/;

function isLikelyArtistTag(tag: string): boolean {
  const t = tag.trim();
  if (t.length < 2 || t.length > 40) return false;
  if (!/[A-Za-zÀ-ÿ]/.test(t)) return false;
  if (NON_ARTIST_TAG_PATTERN.test(t)) return false;
  if (/\b(?:19|20)\d{2}\b/.test(t)) return false;
  const words = t.split(/\s+/);
  return words.length <= 4;
}

/**
 * Clean a raw YouTube title into `{ artist, title }`.
 *
 * Examples:
 *   "Queen - Bohemian Rhapsody (Karaoke Version)"  -> Queen / Bohemian Rhapsody
 *   "Adele – Rolling in the Deep [Instrumental]"   -> Adele / Rolling in the Deep
 *   "Zoom Karaoke - Dancing Queen (ABBA) (Karaoke)" -> ABBA / Dancing Queen
 *   "Bohemian Rhapsody (Karaoke) [Official Video]" -> "" / Bohemian Rhapsody
 */
export function cleanYouTubeTitle(rawTitle: string): { artist: string; title: string } {
  if (typeof rawTitle !== 'string') return { artist: '', title: '' };

  const decoded = decodeHtmlEntities(rawTitle)
    .replace(/\u00a0/g, ' ')
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .trim();
  if (!decoded) return { artist: '', title: '' };

  // Normalize dashes and pipes into a single " - " separator.
  let working = decoded
    .replace(/\s*[–—―]\s*/g, ' - ')
    .replace(/\s*\|\s*/g, ' - ');

  // Remove noise brackets, keep meaningful ones such as "(I Can't Get No)".
  working = working.replace(BRACKET_GROUP_PATTERN, (group) => {
    const inner = group.slice(1, -1);
    return BRACKET_NOISE_PATTERN.test(inner) ? ' ' : group;
  });

  // Remove bare karaoke-channel brands and promo phrases.
  working = working.replace(BARE_NOISE_PATTERN, ' ');

  // Clean up leftovers: empty brackets, duplicate separators, dangling dashes.
  let cleaned = working
    .replace(/(?:\s*-\s*){2,}/g, ' - ')
    .replace(/\s+/g, ' ')
    .trim();
  cleaned = cleaned.replace(LEADING_JUNK_PATTERN, '').replace(TRAILING_JUNK_PATTERN, '');
  cleaned = cleaned.replace(/(?:\s*-\s*){2,}/g, ' - ').trim();

  if (!cleaned) {
    return { artist: '', title: decoded };
  }

  const parts = cleaned
    .split(' - ')
    .map((part) => part.trim().replace(LEADING_JUNK_PATTERN, '').replace(TRAILING_JUNK_PATTERN, '').trim())
    .filter(Boolean);

  if (parts.length >= 2) {
    const artist = parts[0];
    const title = parts.slice(1).join(' - ').trim();
    if (title) return { artist, title };
    return { artist: '', title: artist };
  }

  let title = parts[0] ?? cleaned;
  let artist = '';

  // Fallback for karaoke titles that put the original artist in trailing parens:
  // "Dancing Queen (ABBA)", "Bohemian Rhapsody (Queen)".
  const parenTail = /^(.*\S)\s*[\(\[]([^()\[\]]+)[\)\]]$/.exec(title);
  if (parenTail && isLikelyArtistTag(parenTail[2])) {
    const candidateTitle = parenTail[1].trim();
    if (candidateTitle) {
      artist = parenTail[2].trim();
      title = candidateTitle;
    }
  }

  // Final tidy: no empty parens / dangling separators in either part.
  artist = artist.replace(LEADING_JUNK_PATTERN, '').replace(TRAILING_JUNK_PATTERN, '').trim();
  title = title.replace(LEADING_JUNK_PATTERN, '').replace(TRAILING_JUNK_PATTERN, '').trim();

  return { artist, title: title || decoded };
}

/**
 * Build a YouTube search URL for karaoke or instrumental versions.
 */
export function buildYouTubeKaraokeSearchUrl(
  query: string,
  suffix: 'karaoke' | 'instrumental' = 'karaoke'
): string {
  const base = typeof query === 'string' ? query.replace(/\s+/g, ' ').trim() : '';
  const suffixPattern = suffix === 'instrumental' ? /\binstrumental\b/i : /\bkaraoke\b/i;

  let fullQuery: string;
  if (!base) {
    fullQuery = suffix;
  } else if (suffixPattern.test(base)) {
    fullQuery = base;
  } else {
    fullQuery = `${base} ${suffix}`;
  }

  return `https://www.youtube.com/results?search_query=${encodeURIComponent(fullQuery)}`;
}
