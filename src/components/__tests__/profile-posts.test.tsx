import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ProfilePosts from '../profile-posts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const address = '12D3KooWCm8hzun1TM8VqVowUqkE8CYsYAE6LzMCoXRsq8ZaYUEu';
const publicKey = 'K78ZChw9hQ839Qj5DcmWUP/OSd+oFi/XIQHEjCmv8Zo';
const state = vi.hoisted(() => ({
  feed: [] as unknown[],
  status: 'succeeded',
  origins: new Map<string, object>(),
  loadMore: vi.fn(),
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@bitsocial/bitsocial-react-hooks', () => ({
  useFeed: () => ({ feed: state.feed, state: state.status, hasMore: true, loadMore: state.loadMore }),
  useCrosspost: ({ crosspost }: { crosspost: { cid: string } }) => state.origins.get(crosspost.cid) ?? {},
}));

function copy(cid: string, timestamp: number, key = publicKey) {
  return {
    crosspost: { cid, comment: { timestamp, title: cid, content: 'saved ' + cid, communityAddress: 'origin.bso', signature: { publicKey: key, type: 'ed25519' } } },
  };
}

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement('div');
  root = createRoot(container);
  state.status = 'succeeded';
  state.origins.clear();
  state.loadMore.mockClear();
});
afterEach(async () => {
  await act(async () => root.unmount());
});

async function render() {
  await act(async () => {
    root.render(
      <MemoryRouter>
        <ProfilePosts address={address} />
      </MemoryRouter>,
    );
  });
}

describe('public profile history', () => {
  it('keeps only the author’s visible copies in original time order and links only confirmed live posts', async () => {
    state.feed = [
      copy('removed', 2),
      copy('live', 4),
      copy('unconfirmed', 1),
      copy('deleted', 3),
      copy('live', 5),
      copy('foreign', 6, 'invalid'),
      { ...copy('hidden', 7), edit: { deleted: true } },
    ];
    for (const cid of ['live', 'removed', 'deleted', 'unconfirmed']) {
      state.origins.set(cid, {
        isCommunityVerified: true,
        title: 'edited',
        communityAddress: 'origin.bso',
        raw: {
          commentUpdate: { cid: cid === 'unconfirmed' ? 'different' : cid, removed: cid === 'removed' || cid === 'unconfirmed', edit: { deleted: cid === 'deleted' } },
        },
      });
    }
    await render();
    const entries = [...container.querySelectorAll('li')].map((element) => element.textContent);
    expect(entries).toHaveLength(4);
    expect(entries[0]).toContain('editedprofile.origin');
    expect(entries[1]).toContain('saved deletedprofile.deleted');
    expect(entries[2]).toContain('saved removedprofile.removed');
    expect(entries[3]).toContain('saved unconfirmedprofile.unconfirmed');
    expect([...container.querySelectorAll('a')].map((link) => link.getAttribute('href'))).toEqual(['/c/origin.bso/t/live']);
  });

  it('opens confirmed replies through the topic and includes direct links', async () => {
    state.feed = [copy('reply', 1), { cid: 'link', timestamp: 2, link: 'https://example.org/', signature: { type: 'ed25519', publicKey } }];
    state.origins.set('reply', { isCommunityVerified: true, postCid: 'topic', communityAddress: 'origin.bso', raw: { commentUpdate: { cid: 'reply' } } });
    await render();
    expect(container.querySelector('a')?.getAttribute('href')).toBe('/c/origin.bso/t/topic');
    expect(container.textContent).toContain('https://example.org/');
  });

  it('reports a failed feed even without a thrown error', async () => {
    state.feed = [];
    state.status = 'failed';
    await render();
    expect(container.textContent).toContain('profile.historyFailed');
  });

  it('shows the owner’s direct profile post and excludes a post from another key', async () => {
    state.feed = [
      { cid: 'direct', timestamp: 3, content: 'Published on my node', signature: { type: 'ed25519', publicKey } },
      { cid: 'other', content: 'Other', signature: { type: 'ed25519', publicKey: 'wrong' } },
    ];
    await render();
    expect(container.querySelectorAll('li')).toHaveLength(1);
    expect(container.textContent).toContain('Published on my node');
  });
  it('can fetch the next page even when every copy on this page is hidden', async () => {
    state.feed = [{ ...copy('hidden', 1), removed: true }];
    await render();
    expect(container.querySelector('li')).toBeNull();
    await act(async () => container.querySelector('button')!.click());
    expect(state.loadMore).toHaveBeenCalledOnce();
  });
});

it('ends the initial spinner for an unresolved key and still renders late posts', async () => {
  vi.useFakeTimers();
  try {
    state.feed = [];
    state.status = 'fetching';
    await render();
    expect(container.textContent).toContain('topics.loading');
    await act(async () => {
      vi.advanceTimersByTime(15000);
    });
    expect(container.textContent).toContain('profile.historyPending');
    state.feed = [copy('late', 10)];
    await render();
    expect(container.textContent).toContain('saved late');
    expect(container.textContent).not.toContain('profile.historyPending');
  } finally {
    vi.useRealTimers();
  }
});
