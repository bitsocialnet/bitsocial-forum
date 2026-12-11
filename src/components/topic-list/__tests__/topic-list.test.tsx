import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import LatestTopic from '../../latest-topic';
import TopicList from '..';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const act = (React as { act?: (cb: () => void | Promise<void>) => void | Promise<void> }).act as (cb: () => void | Promise<void>) => void | Promise<void>;

const testState = vi.hoisted(() => ({
  feedState: 'fetching-ipns',
  hasMore: true,
  loadStatuses: [] as Array<{ firstLoadFailed: boolean }>,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@bitsocial/bitsocial-react-hooks', () => ({
  useFeed: () => ({ feed: [], hasMore: testState.hasMore, state: testState.feedState, loadMore: vi.fn() }),
  useCommunities: () => ({ communityLoadStatuses: testState.loadStatuses }),
}));

let container: HTMLDivElement;
let root: Root;

async function render(element: React.ReactNode) {
  await act(async () => {
    root.render(<MemoryRouter>{element}</MemoryRouter>);
  });
}

const renderTopicList = (communityAddresses: string[]) =>
  render(<TopicList communityAddresses={communityAddresses} sortType='active' getTagPath={(tag) => `/search?q=${tag}`} />);

beforeEach(() => {
  testState.feedState = 'fetching-ipns';
  testState.hasMore = true;
  testState.loadStatuses = [{ firstLoadFailed: false }];
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe('TopicList', () => {
  it('reports an empty feed whose eligible communities have all failed', async () => {
    testState.feedState = 'failed';
    await renderTopicList(['gone.bso']);
    expect(container.textContent).toBe('topics.unreachable');
  });

  it('keeps loading while any community is on its first attempt', async () => {
    testState.loadStatuses = [{ firstLoadFailed: true }, { firstLoadFailed: false }];
    await renderTopicList(['offline.bso', 'slow.bso']);
    expect(container.textContent).toBe('topics.loading');
  });

  it('shows retrying when all communities had a failed attempt but the feed can still recover', async () => {
    testState.loadStatuses = [{ firstLoadFailed: true }, { firstLoadFailed: true }];
    await renderTopicList(['gone.bso', 'offline.bso']);
    expect(container.textContent).toBe('topics.retrying');
  });

  it('shows a loaded feed without posts as empty', async () => {
    testState.hasMore = false;
    await renderTopicList(['quiet.bso']);
    expect(container.textContent).toBe('topics.empty');
  });
});

describe('LatestTopic', () => {
  it('reports a section community that failed to load', async () => {
    testState.feedState = 'failed';
    await render(<LatestTopic communityAddress='gone.bso' />);
    expect(container.textContent).toBe('topics.unreachable');
  });

  it('reports a section community whose load is being retried', async () => {
    testState.loadStatuses = [{ firstLoadFailed: true }];
    await render(<LatestTopic communityAddress='offline.bso' />);
    expect(container.textContent).toBe('topics.retrying');
  });
});
