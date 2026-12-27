import { afterEach, expect, it } from 'vitest';
import { pageKind } from '../report-client';

const initialHash = location.hash;
afterEach(() => {
  location.hash = initialHash;
});

it.each([
  ['#/c/private.bso/t/secret-cid?reply=private', 'Topic'],
  ['#/c/private.bso/new', 'Community'],
  ['#/search?q=private', 'Search'],
  ['#/general', 'Section'],
  ['#/unknown-private-path', 'Other'],
])('includes only the page category for %s', (hash, kind) => {
  location.hash = hash;
  expect(pageKind()).toBe(kind);
});
