import { describe, expect, it } from 'vitest';
import { formatSearchQuery, getSearchFeedFilter, getSearchPath, parseSearchQuery } from '../search';

describe('parseSearchQuery', () => {
  it('separates tokens from free text', () => {
    expect(parseSearchQuery('section:bso tag:Chain  bridge   fees')).toEqual({ text: 'bridge fees', tags: ['Chain'], section: 'bso' });
    expect(parseSearchQuery('tag:"Feature request" community:askseedit.bso')).toEqual({ text: '', tags: ['Feature request'], community: 'askseedit.bso' });
  });

  it('keeps unknown key:value text, such as URLs, as free text', () => {
    expect(parseSearchQuery('see https://docs.bitsocial.net').text).toBe('see https://docs.bitsocial.net');
  });
});

describe('formatSearchQuery and getSearchPath', () => {
  it('round-trips through the parser, quoting values with spaces', () => {
    const query = { section: '5chan', tags: ['Feature request'], text: 'dark mode' };
    expect(formatSearchQuery(query)).toBe('section:5chan tag:"Feature request" dark mode');
    expect(parseSearchQuery(formatSearchQuery(query))).toEqual(query);
  });

  it('round-trips tags with quotes, backslashes and edge spaces exactly', () => {
    for (const tag of ['', '   ', '"WIP"', ' padded', 'C++ "std"', 'back\\slash', 'ends with \\']) {
      const query = { text: 'crash', tags: [tag] };
      expect(parseSearchQuery(formatSearchQuery(query))).toEqual(query);
      // A tag link must find the topic it was clicked on.
      const q = new URLSearchParams(getSearchPath({ tags: [tag] }).split('?')[1]).get('q') ?? '';
      expect(getSearchFeedFilter(parseSearchQuery(q))!.filter({ title: 'x', flairs: [{ text: tag }] })).toBe(true);
    }
  });

  it('keeps existing links with quoted tags working', () => {
    expect(parseSearchQuery('tag:"Feature request" section:" bso "')).toEqual({ text: '', tags: ['Feature request'], section: 'bso' });
  });

  it('reads saved links whose old formatter left a trailing backslash before the closing quote', () => {
    const legacy = String.raw`tag:"foo bar\"`;
    expect(parseSearchQuery(legacy)).toEqual({ text: '', tags: ['foo bar\\'] });
    expect(parseSearchQuery(`${legacy} section:bso tag:"Feature request" crash`)).toEqual({
      text: 'crash',
      tags: ['foo bar\\', 'Feature request'],
      section: 'bso',
    });
    expect(parseSearchQuery(`${legacy} community:"dev forum" tag:Bug`)).toEqual({
      text: '',
      tags: ['foo bar\\', 'Bug'],
      community: 'dev forum',
    });
  });

  it('prefers a complete escaped value when a quote inside a flair looks like an old token boundary', () => {
    const query = { text: 'after', tags: ['foo bar" tag:Bug', 'ends with \\', 'next tag'] };
    expect(parseSearchQuery(formatSearchQuery(query))).toEqual(query);
  });

  it('builds the search page URL', () => {
    expect(getSearchPath({ section: 'bso', tags: ['Chain'] })).toBe('/search?q=section%3Abso+tag%3AChain');
    expect(getSearchPath('  ')).toBe('/search');
  });
});

describe('getSearchFeedFilter', () => {
  it('matches every tag and every word of the text in the title or body', () => {
    const filter = getSearchFeedFilter(parseSearchQuery('tag:Bug crash'))!;
    expect(filter.filter({ title: 'App Crash on start', flairs: [{ text: 'Bug' }] })).toBe(true);
    expect(filter.filter({ title: 'Crash', flairs: [{ text: 'Question' }] })).toBe(false);
    expect(filter.filter({ title: 'Slow start', content: 'no crash here', flairs: [{ text: 'Bug' }] })).toBe(true);
    expect(filter.filter({ title: 'Slow start', flairs: [{ text: 'Bug' }] })).toBe(false);
  });

  it('does not filter a query that only scopes communities', () => {
    expect(getSearchFeedFilter(parseSearchQuery('section:bso'))).toBeUndefined();
  });
});
