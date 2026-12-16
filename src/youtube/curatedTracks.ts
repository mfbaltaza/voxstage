import type { TrackItem } from '../types';

/**
 * Curated karaoke library: embeddable, live-verified karaoke videos with a
 * backup video ID in case a primary embed gets taken down or disabled.
 *
 * Key / scale / BPM values describe the original recording so the autotune
 * engine and pitch highway start in the right musical key.
 */
export const CURATED_TRACKS: TrackItem[] = [
  {
    id: 'curated-queen-bohemian-rhapsody',
    videoId: 'yvEcMrstp80',
    backupVideoIds: ['xyF04rAhHaQ'],
    title: 'Bohemian Rhapsody',
    artist: 'Queen',
    thumbnailUrl: 'https://i.ytimg.com/vi/yvEcMrstp80/hqdefault.jpg',
    keyRoot: 10, // Bb
    scale: 'major',
    bpm: 72,
    lrclibQuery: { trackName: 'Bohemian Rhapsody', artistName: 'Queen' },
    isCurated: true,
  },
  {
    id: 'curated-journey-dont-stop-believin',
    videoId: 'gzsSSqAN-jI',
    backupVideoIds: ['1pOFPExPDCY'],
    title: "Don't Stop Believin'",
    artist: 'Journey',
    thumbnailUrl: 'https://i.ytimg.com/vi/gzsSSqAN-jI/hqdefault.jpg',
    keyRoot: 4, // E
    scale: 'major',
    bpm: 119,
    lrclibQuery: { trackName: "Don't Stop Believin'", artistName: 'Journey' },
    isCurated: true,
  },
  {
    id: 'curated-aha-take-on-me',
    videoId: 'B5j-PnzNYlA',
    backupVideoIds: ['GK0hisiU6-c'],
    title: 'Take On Me',
    artist: 'a-ha',
    thumbnailUrl: 'https://i.ytimg.com/vi/B5j-PnzNYlA/hqdefault.jpg',
    keyRoot: 9, // A
    scale: 'major',
    bpm: 169,
    lrclibQuery: { trackName: 'Take On Me', artistName: 'a-ha' },
    isCurated: true,
  },
  {
    id: 'curated-killers-mr-brightside',
    videoId: 'NvZyU7ij_bs',
    backupVideoIds: ['rxbWx2d3bYM'],
    title: 'Mr. Brightside',
    artist: 'The Killers',
    thumbnailUrl: 'https://i.ytimg.com/vi/NvZyU7ij_bs/hqdefault.jpg',
    keyRoot: 1, // C# / Db
    scale: 'major',
    bpm: 148,
    lrclibQuery: { trackName: 'Mr. Brightside', artistName: 'The Killers' },
    isCurated: true,
  },
  {
    id: 'curated-gloria-gaynor-i-will-survive',
    videoId: 'ehqhfZvaPNM',
    backupVideoIds: ['HwzIjdiNlhM'],
    title: 'I Will Survive',
    artist: 'Gloria Gaynor',
    thumbnailUrl: 'https://i.ytimg.com/vi/ehqhfZvaPNM/hqdefault.jpg',
    keyRoot: 9, // A
    scale: 'minor',
    bpm: 116,
    lrclibQuery: { trackName: 'I Will Survive', artistName: 'Gloria Gaynor' },
    isCurated: true,
  },
  {
    id: 'curated-adele-rolling-in-the-deep',
    videoId: 'kFwtiM8m8QY',
    backupVideoIds: ['SRn4Fh47kok'],
    title: 'Rolling in the Deep',
    artist: 'Adele',
    thumbnailUrl: 'https://i.ytimg.com/vi/kFwtiM8m8QY/hqdefault.jpg',
    keyRoot: 0, // C
    scale: 'minor',
    bpm: 105,
    lrclibQuery: { trackName: 'Rolling in the Deep', artistName: 'Adele' },
    isCurated: true,
  },
  {
    id: 'curated-abba-dancing-queen',
    videoId: 'a3vO3thiYV4',
    backupVideoIds: ['qjMSGIfB1j8'],
    title: 'Dancing Queen',
    artist: 'ABBA',
    thumbnailUrl: 'https://i.ytimg.com/vi/a3vO3thiYV4/hqdefault.jpg',
    keyRoot: 9, // A
    scale: 'major',
    bpm: 100,
    lrclibQuery: { trackName: 'Dancing Queen', artistName: 'ABBA' },
    isCurated: true,
  },
  {
    id: 'curated-beatles-let-it-be',
    videoId: '8MeGHWRQyag',
    backupVideoIds: ['XKiK7Wc4I3U'],
    title: 'Let It Be',
    artist: 'The Beatles',
    thumbnailUrl: 'https://i.ytimg.com/vi/8MeGHWRQyag/hqdefault.jpg',
    keyRoot: 0, // C
    scale: 'major',
    bpm: 69,
    lrclibQuery: { trackName: 'Let It Be', artistName: 'The Beatles' },
    isCurated: true,
  },
  {
    id: 'curated-oasis-wonderwall',
    videoId: 'LA6VwQ0HXdE',
    backupVideoIds: ['I4RwbQ9zUEU'],
    title: 'Wonderwall',
    artist: 'Oasis',
    thumbnailUrl: 'https://i.ytimg.com/vi/LA6VwQ0HXdE/hqdefault.jpg',
    keyRoot: 6, // F#
    scale: 'minor',
    bpm: 87,
    lrclibQuery: { trackName: 'Wonderwall', artistName: 'Oasis' },
    isCurated: true,
  },
  {
    id: 'curated-radiohead-creep',
    videoId: 'ZFg3XnyILPk',
    backupVideoIds: ['8mK_remhVlM'],
    title: 'Creep',
    artist: 'Radiohead',
    thumbnailUrl: 'https://i.ytimg.com/vi/ZFg3XnyILPk/hqdefault.jpg',
    keyRoot: 7, // G
    scale: 'major',
    bpm: 92,
    lrclibQuery: { trackName: 'Creep', artistName: 'Radiohead' },
    isCurated: true,
  },
  {
    id: 'curated-bon-jovi-livin-on-a-prayer',
    videoId: 'hzScwAhJY7s',
    backupVideoIds: ['rK5T5gAhqpM'],
    title: "Livin' on a Prayer",
    artist: 'Bon Jovi',
    thumbnailUrl: 'https://i.ytimg.com/vi/hzScwAhJY7s/hqdefault.jpg',
    keyRoot: 4, // E
    scale: 'minor',
    bpm: 123,
    lrclibQuery: { trackName: "Livin' on a Prayer", artistName: 'Bon Jovi' },
    isCurated: true,
  },
];

/**
 * Find a curated track by its primary OR backup video ID.
 * Used to hydrate pasted URLs instantly with verified metadata.
 */
export function findCuratedTrackByVideoId(videoId: string): TrackItem | undefined {
  if (!videoId) return undefined;
  return CURATED_TRACKS.find(
    (track) => track.videoId === videoId || (track.backupVideoIds ?? []).includes(videoId)
  );
}
