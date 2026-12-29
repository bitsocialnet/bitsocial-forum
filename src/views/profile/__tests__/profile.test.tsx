import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAccount, setActiveAccount, type Account } from '@bitsocial/bitsocial-react-hooks';
import { logOutOnForge } from '../../../lib/forge-account';
import { hostProfileOnForge } from '../../../lib/forge-profile';
import * as forgeAccount from '../../../stores/forge-account';
import { useAccountDialog } from '../../../stores/use-account-dialog';
import { createForgeProfile, useForgeProfileStore } from '../../../stores/use-forge-profile-store';
import Profile from '../profile';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const act = (React as { act?: (cb: () => void | Promise<void>) => void | Promise<void> }).act as (cb: () => void | Promise<void>) => void | Promise<void>;

const testState = vi.hoisted(() => ({
  accounts: {} as Record<string, Account>,
  activeId: 'one',
  forgeUrl: undefined as string | undefined,
  accountComments: [] as Array<Record<string, unknown>>,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@bitsocial/bitsocial-react-hooks', () => ({
  useFeed: () => ({ feed: [], hasMore: false }),
  useAccount: () => testState.accounts[testState.activeId],
  setAccount: vi.fn(async (account: Account) => {
    testState.accounts[account.id] = account;
  }),
  setActiveAccount: vi.fn(async (name: string) => {
    testState.activeId = Object.values(testState.accounts).find((item) => item.name === name)!.id;
  }),
  useAccountComments: () => ({ accountComments: testState.accountComments }),
}));
vi.mock('@bitsocial/bitsocial-react-hooks/dist/stores/accounts/accounts-store.js', () => ({
  default: { getState: () => ({ ...testState, activeAccountId: testState.activeId }), subscribe: () => () => {} },
}));
vi.mock('../../../lib/forge-account', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../lib/forge-account')>()),
  logOutOnForge: vi.fn(async () => {}),
}));
vi.mock('../../../lib/forge-profile', () => ({
  getForgeRpcUrl: () => testState.forgeUrl,
  signWithAccountKey: vi.fn(),
  hostProfileOnForge: vi.fn(),
}));

let container: HTMLDivElement;
let root: Root;
const profileNodeButton = () => container.querySelector<HTMLButtonElement>('section[aria-labelledby="profile-node"] button');

function signInLocally() {
  testState.forgeUrl = 'ws://localhost:9876';
  testState.accounts.one.forgeHosting = {
    authKeys: { [testState.forgeUrl]: 'saved-key' },
    signedIn: {
      service: { host: 'localhost:9876', api: 'http://localhost:9876/v1', node: testState.forgeUrl },
      forgeRpcUrl: testState.forgeUrl,
      email: 'reader@example.test',
      signedInAt: 1,
    },
  };
}

async function render() {
  await act(async () => {
    root.render(
      <MemoryRouter>
        <Profile />
      </MemoryRouter>,
    );
  });
}

beforeEach(() => {
  vi.mocked(hostProfileOnForge).mockReset();
  useForgeProfileStore.setState({ byAccount: {} });
  testState.activeId = 'one';
  useAccountDialog.setState({ mode: null });
  testState.accounts = {
    one: { id: 'one', author: { address: '12D3KooWAuthorAddress', displayName: 'Rinse' }, signer: { address: '12D3KooWAuthorAddress', privateKey: 'device-key' } },
  };
  testState.forgeUrl = undefined;
  testState.accountComments = [];
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe('Profile', () => {
  it('shows the active account and disables creation without a Forge host', async () => {
    await render();

    expect(container.querySelector('h1')?.textContent).toBe('Rinse');
    expect(container.textContent).toContain('12D3KooWAuthorAddress');
    const createButton = [...container.querySelectorAll('button')].find((button) => button.textContent === 'profile.createNode');
    expect(createButton?.disabled).toBe(true);
    expect(container.textContent).toContain('profile.noPosts');
  });

  it('links to security settings on the registered service even with a separate profile node', async () => {
    signInLocally();
    const hosting = testState.accounts.one.forgeHosting;
    hosting.signedIn.service.settings = 'http://localhost:9876/dashboard#security';
    hosting.ownNode = { url: 'wss://other.example', authKey: 'local-key' };
    await render();
    const link = container.querySelector('a[href="http://localhost:9876/dashboard#security"]');
    expect(link?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(container.innerHTML).not.toContain('saved-key');
    expect(container.innerHTML).not.toContain('local-key');
  });

  it('offers email sign-in to a guest with an existing device key', async () => {
    testState.forgeUrl = 'ws://localhost:9876';
    testState.accounts.one.forgeHosting = { authKeys: { [testState.forgeUrl]: 'legacy-key' } };
    await render();
    expect(profileNodeButton()).toBeNull();
    expect(container.textContent).not.toContain(testState.accounts.one.signer.address);
    await act(async () => container.querySelector('button')!.click());
    expect(useAccountDialog.getState().mode).toBe('login');
    expect(hostProfileOnForge).not.toHaveBeenCalled();
  });

  it('creates on demand when signed in and reopens the saved community after remounting', async () => {
    signInLocally();
    const profile = { address: testState.accounts.one.signer.address, forgeRpcUrl: testState.forgeUrl!, createdAt: 1 };
    vi.mocked(hostProfileOnForge).mockResolvedValue(profile);
    await render();
    expect(hostProfileOnForge).not.toHaveBeenCalled();
    await act(async () => profileNodeButton()!.click());
    expect(testState.accounts.one.forgeHosting).toMatchObject({ authKeys: { [profile.forgeRpcUrl]: 'saved-key' }, profile });
    await act(async () => root.render(null));
    await render();
    expect(container.querySelector('[role="status"]')?.textContent).toBe('profile.nodeCreated');
    expect(container.querySelector(`a[href="/c/${profile.address}"]`)).not.toBeNull();
    expect(profileNodeButton()).toBeNull();
    expect(hostProfileOnForge).toHaveBeenCalledTimes(1);
  });

  it('keeps a failed attempt retryable without exposing credentials or switching the target account', async () => {
    signInLocally();
    const profile = { address: testState.accounts.one.signer.address, forgeRpcUrl: testState.forgeUrl!, createdAt: 1 };
    const host = vi.mocked(hostProfileOnForge);
    host.mockRejectedValueOnce(new Error('ws://localhost:9876/saved-key'));
    await render();
    await act(async () => profileNodeButton()!.click());
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('profile.nodeFailed');
    expect(container.textContent).not.toContain('saved-key');
    expect(testState.accounts.one.forgeHosting.profile).toBeUndefined();

    host.mockImplementationOnce(async () => {
      testState.activeId = 'two';
      testState.accounts.two = { id: 'two', signer: { address: 'another' } };
      testState.accounts.one = { ...testState.accounts.one, name: 'edited during request' };
      await createForgeProfile('one');
      return profile;
    });
    await act(async () => profileNodeButton()!.click());
    expect(host.mock.calls[1][0].authKey).toBe('saved-key');
    expect(host).toHaveBeenCalledTimes(2);
    expect(testState.accounts.one).toMatchObject({ name: 'edited during request', forgeHosting: { profile } });
    expect(testState.accounts.two.forgeHosting).toBeUndefined();
  });

  it.each([true, false])('clears a guest logout failure when the same account logs in again (credential ID present: %s)', async (hasCredentialId) => {
    signInLocally();
    if (hasCredentialId) testState.accounts.one.forgeHosting.signedIn.credentialId = 'old-session';
    testState.accounts.guest = { id: 'guest', signer: { address: 'separate-key' } };
    let rejectLogout!: (error: Error) => void;
    const logout = vi.spyOn(forgeAccount, 'logOut').mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectLogout = reject;
        }),
    );
    try {
      await render();
      const button = [...container.querySelectorAll('button')].find((button) => button.textContent === 'auth.logout')!;
      await act(async () => button.click());
      testState.activeId = 'guest';
      await render();
      await act(async () => rejectLogout(new Error('storage unavailable')));
      expect(container.textContent).toContain('auth.guestTitle');
      expect(container.querySelector('[role="alert"]')?.textContent).toBe('auth.logoutFailed');
      testState.activeId = 'one';
      const hosting = testState.accounts.one.forgeHosting;
      hosting.authKeys[testState.forgeUrl!] = 'fresh-session-key';
      hosting.signedIn = { ...hosting.signedIn, ...(hasCredentialId ? { credentialId: 'new-session' } : { signedInAt: 2 }) };
      await render();
      expect(container.querySelector('[role="alert"]')).toBeNull();
      testState.activeId = 'guest';
      await render();
      expect(container.querySelector('[role="alert"]')).toBeNull();
    } finally {
      logout.mockRestore();
    }
  });

  it('recovers the original logout after navigating away from Profile and back as the guest', async () => {
    signInLocally();
    testState.accounts.one.name = 'Registered';
    testState.accounts.guest = { id: 'guest', name: 'Guest', signer: { address: 'separate-key' }, forgeHosting: { browsingGuest: true } };
    vi.mocked(setAccount).mockRejectedValueOnce(new Error('clear unavailable'));
    vi.mocked(setActiveAccount)
      .mockImplementationOnce(async () => {
        testState.activeId = 'guest';
      })
      .mockRejectedValueOnce(new Error('switch back unavailable'));
    await act(async () =>
      root.render(
        <MemoryRouter initialEntries={['/profile']}>
          <Link to='/section'>Section</Link>
          <Link to='/profile'>Profile</Link>
          <Routes>
            <Route path='/profile' element={<Profile />} />
            <Route path='/section' element={<p>Section content</p>} />
          </Routes>
        </MemoryRouter>,
      ),
    );
    const click = async (label: string) => {
      const control = [...container.querySelectorAll<HTMLElement>('button, a')].find((element) => element.textContent === label);
      expect(control).toBeDefined();
      await act(async () => control!.click());
    };
    await click('auth.logout');
    expect(container.textContent).toContain('auth.guestTitle');
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('auth.logoutFailed');
    await click('Section');
    expect(container.textContent).toContain('Section content');
    expect(container.textContent).not.toContain('auth.guestTitle');
    await click('Profile');
    expect(container.textContent).toContain('auth.guestTitle');
    await click('auth.retryLogout');
    expect(testState.accounts.one.forgeHosting.signedOut).toBe(true);
    expect(logOutOnForge).toHaveBeenCalledWith(expect.objectContaining({ node: testState.forgeUrl }), 'saved-key');
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.textContent).not.toContain('auth.retryLogout');
  });

  it('offers the retry after logging out to an identity without email', async () => {
    signInLocally();
    testState.accounts.one.name = 'Registered';
    testState.accounts.own = { id: 'own', name: 'Own', signer: { address: 'own-key' }, forgeHosting: { localIdentity: true, deviceOnly: true } };
    vi.mocked(setAccount).mockRejectedValueOnce(new Error('clear unavailable'));
    vi.mocked(setActiveAccount)
      .mockImplementationOnce(async () => {
        testState.activeId = 'own';
      })
      .mockRejectedValueOnce(new Error('switch back unavailable'));
    const click = async (label: string) => {
      const button = [...container.querySelectorAll('button')].find((element) => element.textContent === label);
      expect(button).toBeDefined();
      await act(async () => button!.click());
    };
    await render();
    await click('auth.logout');
    await render();
    expect(testState.activeId).toBe('own');
    expect(container.textContent).not.toContain('auth.guestTitle');
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('auth.logoutFailed');
    await click('auth.retryLogout');
    await render();
    expect(testState.accounts.one.forgeHosting.signedOut).toBe(true);
    expect(logOutOnForge).toHaveBeenCalledWith(expect.objectContaining({ node: testState.forgeUrl }), 'saved-key');
    expect(container.textContent).not.toContain('auth.retryLogout');
  });

  it('respects an account configured with its own RPC node', async () => {
    testState.forgeUrl = 'ws://localhost:9876';
    testState.accounts.one.pkcOptions = { pkcRpcClientsOptions: ['ws://localhost:9138'] };
    await render();
    expect(container.querySelector('button')?.disabled).toBe(true);
    expect(hostProfileOnForge).not.toHaveBeenCalled();
  });

  it('lists the newest posts first, linking replies to their topic and leaving pending ones unlinked', async () => {
    testState.accountComments = [
      { cid: 'QmTopic', communityAddress: 'pkc.bso', title: 'Older topic', timestamp: 1 },
      { cid: 'QmReply', postCid: 'QmTopic', parentCid: 'QmTopic', communityAddress: 'pkc.bso', content: 'A reply', timestamp: 2 },
      { communityAddress: 'pkc.bso', title: 'Still publishing', timestamp: 3 },
    ];
    await render();

    const items = [...container.querySelectorAll('section[aria-labelledby="profile-posts"] li')].map((item) => item.textContent);
    expect(items[0]).toContain('Still publishing');
    expect(items[0]).toContain('profile.pending');
    expect(container.querySelector('a[href="/c/pkc.bso/t/QmTopic"]')?.textContent).toBe('A reply');
    expect(container.querySelectorAll('a[href="/c/pkc.bso/t/QmTopic"]')).toHaveLength(2);
  });
});
