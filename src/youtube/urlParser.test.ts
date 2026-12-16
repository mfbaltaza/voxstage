import { describe, expect, it } from 'vitest';
import {
  buildYouTubeKaraokeSearchUrl,
  cleanYouTubeTitle,
  extractYouTubeVideoId,
} from './urlParser';

describe('extractYouTubeVideoId', () => {
  it.each([
    ['standard watch URL', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['watch URL without www', 'https://youtube.com/watch?v=dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['watch URL with extra params', 'https://www.youtube.com/watch?v=gzsSSqAN-jI&t=42s&list=PL123', 'gzsSSqAN-jI'],
    ['v param not first', 'https://www.youtube.com/watch?feature=share&v=B5j-PnzNYlA&ab_channel=Test', 'B5j-PnzNYlA'],
    ['mobile watch URL', 'https://m.youtube.com/watch?v=NvZyU7ij_bs', 'NvZyU7ij_bs'],
    ['YouTube Music watch URL', 'https://music.youtube.com/watch?v=ehqhfZvaPNM&si=abc', 'ehqhfZvaPNM'],
    ['youtu.be short URL', 'https://youtu.be/kFwtiM8m8QY', 'kFwtiM8m8QY'],
    ['youtu.be with share params', 'https://youtu.be/a3vO3thiYV4?si=xyz123&t=10', 'a3vO3thiYV4'],
    ['youtu.be without www scheme', 'youtu.be/8MeGHWRQyag', '8MeGHWRQyag'],
    ['shorts URL', 'https://www.youtube.com/shorts/LA6VwQ0HXdE', 'LA6VwQ0HXdE'],
    ['shorts URL with query', 'https://youtube.com/shorts/ZFg3XnyILPk?feature=share', 'ZFg3XnyILPk'],
    ['embed URL', 'https://www.youtube.com/embed/hzScwAhJY7s', 'hzScwAhJY7s'],
    ['embed URL with params', 'https://www.youtube.com/embed/xyF04rAhHaQ?rel=0&autoplay=1', 'xyF04rAhHaQ'],
    ['nocookie embed URL', 'https://www.youtube-nocookie.com/embed/1pOFPExPDCY', '1pOFPExPDCY'],
    ['live URL', 'https://www.youtube.com/live/GK0hisiU6-c?si=test', 'GK0hisiU6-c'],
    ['raw 11-character ID', 'dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['raw ID with URL-safe chars', 'yvEcMrstp-0', 'yvEcMrstp-0'],
    ['raw ID with underscores', 'NvZyU7ij_bs', 'NvZyU7ij_bs'],
    ['surrounding whitespace', '   https://youtu.be/dQw4w9WgXcQ   ', 'dQw4w9WgXcQ'],
    ['wrapped in angle brackets', '<https://www.youtube.com/watch?v=dQw4w9WgXcQ>', 'dQw4w9WgXcQ'],
    ['wrapped in quotes', '"dQw4w9WgXcQ"', 'dQw4w9WgXcQ'],
    ['scheme-less watch URL', 'www.youtube.com/watch?v=dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['scheme-less music URL', 'music.youtube.com/watch?v=dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['protocol-relative URL', '//www.youtube.com/watch?v=dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['uppercase host', 'https://WWW.YOUTUBE.COM/watch?v=dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
  ])('extracts the video ID from %s', (_label, input, expected) => {
    expect(extractYouTubeVideoId(input)).toBe(expected);
  });

  it.each([
    ['empty string', ''],
    ['whitespace only', '   '],
    ['too short raw ID', 'abc123'],
    ['too long raw ID', 'dQw4w9WgXcQextra'],
    ['invalid characters in raw ID', 'dQw4w9WgXc!'],
    ['non-YouTube URL', 'https://vimeo.com/12345678901'],
    ['look-alike domain', 'https://notyoutube.com/watch?v=dQw4w9WgXcQ'],
    ['youtube as subdomain of evil host', 'https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ'],
    ['watch URL without a v param', 'https://www.youtube.com/watch'],
    ['watch URL with short v param', 'https://www.youtube.com/watch?v=abc'],
    ['playlist-only URL', 'https://www.youtube.com/playlist?list=PL1234567890'],
    ['channel URL', 'https://www.youtube.com/@SomeChannel'],
    ['videoseries embed', 'https://www.youtube.com/embed/videoseries?list=PL123'],
    ['youtu.be without an ID', 'https://youtu.be/'],
    ['youtu.be with a short ID', 'https://youtu.be/abc'],
    ['shorts without an ID', 'https://www.youtube.com/shorts/'],
    ['raw sentence', 'play bohemian rhapsody karaoke'],
    ['javascript URL', 'javascript:alert(1)'],
    ['non-string input', null],
  ])('returns null for %s', (_label, input) => {
    expect(extractYouTubeVideoId(input as string)).toBeNull();
  });

  it('prefers the v parameter on watch URLs and ignores unrelated IDs in the path', () => {
    expect(
      extractYouTubeVideoId('https://www.youtube.com/watch?v=gzsSSqAN-jI&pp=ygUKYm9oZW1pYW4')
    ).toBe('gzsSSqAN-jI');
  });
});

describe('cleanYouTubeTitle', () => {
  it('splits "Artist - Title" and strips karaoke noise', () => {
    expect(cleanYouTubeTitle('Queen - Bohemian Rhapsody (Karaoke Version)')).toEqual({
      artist: 'Queen',
      title: 'Bohemian Rhapsody',
    });
  });

  it('handles en dash and em dash separators', () => {
    expect(cleanYouTubeTitle("Journey – Don't Stop Believin' (Official Video)")).toEqual({
      artist: 'Journey',
      title: "Don't Stop Believin'",
    });
    expect(cleanYouTubeTitle('The Killers — Mr. Brightside (Lyrics)')).toEqual({
      artist: 'The Killers',
      title: 'Mr. Brightside',
    });
  });

  it('strips [Instrumental], (Official Video), (Lyrics), [HD] and similar tags', () => {
    expect(cleanYouTubeTitle('Adele - Rolling in the Deep [Instrumental]')).toEqual({
      artist: 'Adele',
      title: 'Rolling in the Deep',
    });
    expect(cleanYouTubeTitle('a-ha - Take On Me (Official Music Video) [HD]')).toEqual({
      artist: 'a-ha',
      title: 'Take On Me',
    });
    expect(cleanYouTubeTitle('Radiohead - Creep (Karaoke) [Official Video]')).toEqual({
      artist: 'Radiohead',
      title: 'Creep',
    });
    expect(cleanYouTubeTitle('The Beatles - Let It Be (Remastered 2009)')).toEqual({
      artist: 'The Beatles',
      title: 'Let It Be',
    });
    expect(cleanYouTubeTitle('Gloria Gaynor - I Will Survive (Live at the BBC)')).toEqual({
      artist: 'Gloria Gaynor',
      title: 'I Will Survive',
    });
  });

  it('strips Zoom Karaoke / Stingray Karaoke / Sing King brands and extracts a trailing artist tag', () => {
    expect(cleanYouTubeTitle('Zoom Karaoke - Dancing Queen (ABBA) (Karaoke Version)')).toEqual({
      artist: 'ABBA',
      title: 'Dancing Queen',
    });
    expect(cleanYouTubeTitle('Stingray Karaoke - Bohemian Rhapsody (Queen)')).toEqual({
      artist: 'Queen',
      title: 'Bohemian Rhapsody',
    });
    expect(cleanYouTubeTitle('Sing King Karaoke - Adele - Rolling in the Deep (Karaoke)')).toEqual({
      artist: 'Adele',
      title: 'Rolling in the Deep',
    });
  });

  it('moves a trailing "(Artist)" tag into artist when no dash separator exists', () => {
    expect(cleanYouTubeTitle('Let It Be (The Beatles) (Karaoke)')).toEqual({
      artist: 'The Beatles',
      title: 'Let It Be',
    });
    expect(cleanYouTubeTitle('Take On Me (a-ha) [Karaoke]')).toEqual({
      artist: 'a-ha',
      title: 'Take On Me',
    });
  });

  it('does not mistake version descriptors in parentheses for an artist', () => {
    expect(cleanYouTubeTitle('Creep (Acoustic)')).toEqual({
      artist: '',
      title: 'Creep (Acoustic)',
    });
    expect(cleanYouTubeTitle('Wonderwall (Live at Knebworth)')).toEqual({
      artist: '',
      title: 'Wonderwall',
    });
  });

  it('returns an empty artist and cleaned title when no separator is present', () => {
    expect(cleanYouTubeTitle('Bohemian Rhapsody (Karaoke) [Official Video]')).toEqual({
      artist: '',
      title: 'Bohemian Rhapsody',
    });
    expect(cleanYouTubeTitle('Oasis - Wonderwall (Karaoke Version)')).toEqual({
      artist: 'Oasis',
      title: 'Wonderwall',
    });
  });

  it('preserves meaningful parentheticals and hyphenated names', () => {
    expect(cleanYouTubeTitle('Queen & David Bowie - Under Pressure (Karaoke Version)')).toEqual({
      artist: 'Queen & David Bowie',
      title: 'Under Pressure',
    });
    expect(cleanYouTubeTitle('Twenty-One Pilots - Stressed Out (Karaoke)')).toEqual({
      artist: 'Twenty-One Pilots',
      title: 'Stressed Out',
    });
    expect(cleanYouTubeTitle('AC/DC - Back in Black (Karaoke Version)')).toEqual({
      artist: 'AC/DC',
      title: 'Back in Black',
    });
    expect(cleanYouTubeTitle("The Rolling Stones - (I Can't Get No) Satisfaction")).toEqual({
      artist: 'The Rolling Stones',
      title: "(I Can't Get No) Satisfaction",
    });
  });

  it('removes un-bracketed karaoke phrases and pipe separators', () => {
    expect(cleanYouTubeTitle('Adele - Rolling in the Deep Karaoke Version')).toEqual({
      artist: 'Adele',
      title: 'Rolling in the Deep',
    });
    expect(cleanYouTubeTitle('Queen - Bohemian Rhapsody (Official Video) | Karaoke')).toEqual({
      artist: 'Queen',
      title: 'Bohemian Rhapsody',
    });
    expect(cleanYouTubeTitle('Queen - Bohemian Rhapsody - Zoom Karaoke')).toEqual({
      artist: 'Queen',
      title: 'Bohemian Rhapsody',
    });
  });

  it('decodes HTML entities and normalizes whitespace', () => {
    expect(cleanYouTubeTitle('Guns N&#39; Roses - Sweet Child O&#39; Mine (Karaoke)')).toEqual({
      artist: "Guns N' Roses",
      title: "Sweet Child O' Mine",
    });
    expect(cleanYouTubeTitle('  Queen   -   Bohemian   Rhapsody   (Karaoke)  ')).toEqual({
      artist: 'Queen',
      title: 'Bohemian Rhapsody',
    });
    expect(cleanYouTubeTitle('Rock &amp; Roll - Led Zeppelin Tribute')).toEqual({
      artist: 'Rock & Roll',
      title: 'Led Zeppelin Tribute',
    });
  });

  it('keeps multiple hyphens in the title after the first separator', () => {
    expect(cleanYouTubeTitle('Artist - Part One - Part Two (Karaoke)')).toEqual({
      artist: 'Artist',
      title: 'Part One - Part Two',
    });
  });

  it('handles empty and whitespace-only titles safely', () => {
    expect(cleanYouTubeTitle('')).toEqual({ artist: '', title: '' });
    expect(cleanYouTubeTitle('   ')).toEqual({ artist: '', title: '' });
  });

  it('never returns an empty title for non-empty input', () => {
    const result = cleanYouTubeTitle('(Karaoke)');
    expect(result.title.length).toBeGreaterThan(0);
    expect(result.artist).toBe('');
  });
});

describe('buildYouTubeKaraokeSearchUrl', () => {
  const decodeQuery = (url: string) =>
    decodeURIComponent(new URL(url).searchParams.get('search_query') ?? '');

  it('builds a YouTube search URL with the karaoke suffix by default', () => {
    const url = buildYouTubeKaraokeSearchUrl('Queen Bohemian Rhapsody');
    expect(url.startsWith('https://www.youtube.com/results?search_query=')).toBe(true);
    expect(decodeQuery(url)).toBe('Queen Bohemian Rhapsody karaoke');
  });

  it('supports the instrumental suffix', () => {
    const url = buildYouTubeKaraokeSearchUrl('Adele Rolling in the Deep', 'instrumental');
    expect(decodeQuery(url)).toBe('Adele Rolling in the Deep instrumental');
  });

  it('does not duplicate a suffix already present in the query', () => {
    expect(decodeQuery(buildYouTubeKaraokeSearchUrl('Oasis Wonderwall Karaoke'))).toBe(
      'Oasis Wonderwall Karaoke'
    );
    expect(
      decodeQuery(buildYouTubeKaraokeSearchUrl('Oasis Wonderwall instrumental', 'karaoke'))
    ).toBe('Oasis Wonderwall instrumental karaoke');
    expect(
      decodeQuery(buildYouTubeKaraokeSearchUrl('Radiohead Creep KARAOKE', 'karaoke'))
    ).toBe('Radiohead Creep KARAOKE');
  });

  it('collapses whitespace and handles empty queries', () => {
    expect(decodeQuery(buildYouTubeKaraokeSearchUrl('  Bon   Jovi   Livin on a Prayer  '))).toBe(
      'Bon Jovi Livin on a Prayer karaoke'
    );
    expect(decodeQuery(buildYouTubeKaraokeSearchUrl(''))).toBe('karaoke');
    expect(decodeQuery(buildYouTubeKaraokeSearchUrl('   ', 'instrumental'))).toBe('instrumental');
  });

  it('percent-encodes special characters safely', () => {
    const url = buildYouTubeKaraokeSearchUrl("Journey Don't Stop Believin'");
    expect(url).not.toContain(' ');
    expect(url).toContain('search_query=');
    expect(new URL(url).searchParams.get('search_query')).toBe(
      "Journey Don't Stop Believin' karaoke"
    );
    expect(buildYouTubeKaraokeSearchUrl('Rock & Roll')).toContain('%26');
  });
});
