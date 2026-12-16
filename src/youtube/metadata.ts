import { extractYouTubeVideoId } from './urlParser';

export interface YouTubeMetadata {
  /** Raw video title. Empty string when every provider failed. */
  title: string;
  /** Channel / author name, when known. */
  channel: string | null;
  /** Thumbnail URL — always a usable hqdefault fallback at minimum. */
  thumbnailUrl: string;
}

const REQUEST_TIMEOUT_MS = 6500;
const OEMBED_ENDPOINT = 'https://www.youtube.com/oembed?format=json&url=';
const NOEMBED_ENDPOINT = 'https://noembed.com/embed?url=';

function fallbackThumbnail(videoId: string): string {
  return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
}

interface ProviderResult {
  title: string;
  channel: string | null;
  thumbnailUrl: string | null;
}

async function fetchJsonWithTimeout(url: string): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`Metadata request failed with HTTP ${response.status}`);
    }
    return (await response.json()) as unknown;
  } finally {
    clearTimeout(timer);
  }
}

function parseProviderPayload(payload: unknown, rejectErrorField: boolean): ProviderResult | null {
  if (!payload || typeof payload !== 'object') return null;
  const data = payload as Record<string, unknown>;

  // noembed reports failures as `{ error: "..." }` with HTTP 200.
  if (rejectErrorField && typeof data.error === 'string' && data.error.trim() !== '') {
    return null;
  }

  const title = typeof data.title === 'string' ? data.title.trim() : '';
  if (!title) return null;

  const channelRaw = typeof data.author_name === 'string' ? data.author_name : '';
  const channel = channelRaw.trim() ? channelRaw.trim() : null;

  const thumbRaw = typeof data.thumbnail_url === 'string' ? data.thumbnail_url.trim() : '';
  const thumbnailUrl = /^https?:\/\//i.test(thumbRaw) ? thumbRaw : null;

  return { title, channel, thumbnailUrl };
}

/**
 * Fetch title / channel / thumbnail for a YouTube video.
 *
 * Tries YouTube oEmbed first, then noembed, and never throws: if both providers
 * fail it resolves with an empty title and the predictable i.ytimg.com thumbnail.
 */
export async function fetchYouTubeMetadata(videoId: string): Promise<YouTubeMetadata> {
  const rawId = typeof videoId === 'string' ? videoId.trim() : '';
  const id = extractYouTubeVideoId(rawId) ?? rawId;
  const thumbnail = fallbackThumbnail(id);
  if (!id) {
    return { title: '', channel: null, thumbnailUrl: thumbnail };
  }

  const watchUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`;

  // 1) YouTube oEmbed
  try {
    const payload = await fetchJsonWithTimeout(
      `${OEMBED_ENDPOINT}${encodeURIComponent(watchUrl)}`
    );
    const result = parseProviderPayload(payload, false);
    if (result) {
      return {
        title: result.title,
        channel: result.channel,
        thumbnailUrl: result.thumbnailUrl ?? thumbnail,
      };
    }
  } catch {
    // Fall through to the next provider.
  }

  // 2) noembed fallback
  try {
    const payload = await fetchJsonWithTimeout(
      `${NOEMBED_ENDPOINT}${encodeURIComponent(watchUrl)}`
    );
    const result = parseProviderPayload(payload, true);
    if (result) {
      return {
        title: result.title,
        channel: result.channel,
        thumbnailUrl: result.thumbnailUrl ?? thumbnail,
      };
    }
  } catch {
    // Both providers failed — use the safe fallback below.
  }

  return { title: '', channel: null, thumbnailUrl: thumbnail };
}
