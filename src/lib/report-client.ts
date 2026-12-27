import { getSection } from './sections';

export function pageKind(): string {
  const [, page, , subpage] = location.hash.slice(1).split(/[?#]/, 1)[0].split('/');
  if (!page) return 'Categories';
  if (page === 'c') return subpage === 't' ? 'Topic' : 'Community';
  if (page === 'search') return 'Search';
  if (page === 'inbox') return 'Inbox';
  if (page === 'profile') return 'Profile';
  if (page === 'about') return 'About';
  return getSection(page) ? 'Section' : 'Other';
}
