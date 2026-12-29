import { getEthWalletFromPkcPrivateKey, importAccount, setAccount, setActiveAccount, type Account } from '@bitsocial/bitsocial-react-hooks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AccountKeyMismatch,
  changeCredentials,
  continueWithoutEmail,
  exportBareKey,
  getActiveTransport,
  importBareKey,
  logIn,
  logOut,
  removeAccount,
  signUp,
  useGuestLogoutRecovery,
} from '../forge-account';
import { setOwnNode, createForgeProfile, getHostedProfile, getProfileHost, isSignedInAccount, useForgeProfileStore } from '../use-forge-profile-store';

const HOST = 'wss://host.example';
const service = { host: 'host.example', api: 'https://accounts.host.example/v1', node: HOST };
const state = vi.hoisted(() => ({
  accounts: {} as Record<string, Account>,
  activeAccountId: 'guest',
  accountListeners: new Set<() => void>(),
  discover: vi.fn(),
  change: vi.fn(),
  verify: vi.fn(),
  remove: vi.fn(),
  host: 'wss://host.example' as string | undefined,
  signUp: vi.fn(),
  logIn: vi.fn(),
  logOut: vi.fn(),
  lookup: vi.fn(),
  hostProfile: vi.fn(),
  turnstile: vi.fn(),
  createSigner: vi.fn(),
}));

vi.mock('@bitsocial/bitsocial-react-hooks', () => ({ getEthWalletFromPkcPrivateKey: vi.fn(), importAccount: vi.fn(), setAccount: vi.fn(), setActiveAccount: vi.fn() }));
vi.mock('@bitsocial/bitsocial-react-hooks/dist/stores/accounts/accounts-store.js', () => ({
  default: {
    getState: () => state,
    subscribe: (listener: () => void) => {
      state.accountListeners.add(listener);
      return () => state.accountListeners.delete(listener);
    },
  },
}));
vi.mock('../../lib/forge-account', () => ({
  discoverAccountService: state.discover,
  changeForgeCredentials: state.change,
  verifyForgeAccount: state.verify,
  deleteForgeAccount: state.remove,
  normalizeBareKey: (s: string) => s,
  signUpOnForge: state.signUp,
  logInOnForge: state.logIn,
  logOutOnForge: state.logOut,
  normalizeEmail: (email: string) => email.trim().toLowerCase(),
  getForgeAccountErrorCode: (error: { code?: string }) => error.code ?? 'request_failed',
}));
vi.mock('../../lib/forge-profile', () => ({
  getForgeRpcUrl: () => state.host,
  normalizeForgeRpcUrl: (url: string) => url,
  hostProfileOnForge: state.hostProfile,
  lookupForgeProfile: state.lookup,
}));
vi.mock('../../lib/forge-turnstile', () => ({ getTurnstileToken: state.turnstile }));

const makeAccount = (id: string, extra: Account = {}): Account => ({
  id,
  name: `Account ${id}`,
  signer: { address: `${id}-address`, privateKey: `${id}-key` },
  author: { address: `${id}-address` },
  pkc: { createSigner: state.createSigner },
  ...extra,
});
const signedIn = (authKey = 'saved-key', extra = {}) => ({
  authKeys: { [HOST]: authKey },
  signedIn: { service, forgeRpcUrl: HOST, email: 'me@example.com', signedInAt: 1 },
  ...extra,
});
const profile = (address: string) => ({ forgeRpcUrl: HOST, address, createdAt: 1 });
const credentials = { email: ' Me@Example.com ', password: 'correct horse' };
const registration = { ...credentials, displayName: ' Me ' };
const saveAccount = async (account: Account) => {
  state.accounts[account.id] = account;
};
const activateAccount = async (name: string) => {
  const account = Object.values(state.accounts).find((candidate) => candidate.name === name);
  if (!account) throw new Error('account not found');
  state.activeAccountId = account.id;
};

beforeEach(() => {
  vi.resetAllMocks();
  state.host = HOST;
  state.accounts = { guest: makeAccount('guest') };
  state.activeAccountId = 'guest';
  useForgeProfileStore.setState({ byAccount: {} });
  vi.mocked(setAccount).mockImplementation(saveAccount);
  vi.mocked(setActiveAccount).mockImplementation(activateAccount);
  vi.mocked(getEthWalletFromPkcPrivateKey).mockImplementation(async (key) => ({
    address: `wallet-for-${key}`,
    timestamp: 1,
    signature: { signature: 'proof', type: 'eip191' },
  }));
  vi.mocked(importAccount).mockImplementation(async (json: string) => {
    const { account } = JSON.parse(json);
    const id = `account-${Object.keys(state.accounts).length + 1}`;
    state.accounts[id] = makeAccount(id, { ...account, id });
    return state.accounts[id];
  });
  let generated = 0;
  state.createSigner.mockImplementation(async (options?: { privateKey: string }) => {
    if (options) return { address: 'restored-address', privateKey: options.privateKey };
    generated++;
    return { address: `generated-${generated}`, privateKey: `generated-key-${generated}` };
  });
  state.discover.mockResolvedValue(service);
  state.signUp.mockResolvedValue({ authKey: 'new-key', credentialId: 'credential-1' });
  state.logIn.mockResolvedValue({ authKey: 'new-key', privateKey: 'restored-key' });
  state.logOut.mockResolvedValue(undefined);
  state.lookup.mockResolvedValue(undefined);
  state.hostProfile.mockImplementation(async ({ signer }) => profile(signer.address));
});

afterEach(() => vi.unstubAllEnvs());

describe('host-bound sessions', () => {
  it('offers the host to guests, but requires a matching signed-in host and credential', () => {
    const account = state.accounts.guest;
    expect(getProfileHost(account)).toBe(HOST);
    expect(isSignedInAccount(account)).toBe(false);
    account.forgeHosting = { authKeys: { [HOST]: 'legacy-key' } };
    expect(isSignedInAccount(account)).toBe(false);
    account.forgeHosting = signedIn();
    expect(isSignedInAccount(account)).toBe(true);
    state.host = 'wss://another.example';
    expect(isSignedInAccount(account)).toBe(true);
    expect(getProfileHost(account)).toBe(HOST);
    state.host = HOST;
    account.pkcOptions = { pkcRpcClientsOptions: ['ws://localhost:9138'] };
    expect(getProfileHost(account)).toBeUndefined();
    expect(isSignedInAccount(account)).toBe(true);
  });

  it('never creates a profile from a guest or a legacy key-only credential', async () => {
    state.accounts.guest.forgeHosting = { authKeys: { [HOST]: 'legacy-key' } };
    await expect(createForgeProfile('guest')).resolves.toBe(false);
    expect(state.hostProfile).not.toHaveBeenCalled();
  });
});

describe('signUp', () => {
  it('enrolls the current key and automatically hosts the profile without losing local history', async () => {
    const history = ['local-comment'];
    state.accounts.guest.history = history;
    const checked = { ...service, antispam: { type: 'turnstile', sitekey: 'site-key' } };
    state.discover.mockResolvedValueOnce(checked);
    state.turnstile.mockResolvedValue('proof');

    await expect(signUp(registration)).resolves.toEqual({ isActiveAccount: true });
    await vi.waitFor(() => expect(getHostedProfile(state.accounts.guest)).toBeDefined());

    expect(state.turnstile).toHaveBeenCalledWith('site-key', undefined);
    expect(state.signUp).toHaveBeenCalledWith({
      service: checked,
      ...credentials,
      accountPrivateKey: 'guest-key',
      turnstileToken: 'proof',
    });
    expect(state.accounts.guest).toMatchObject({
      history,
      author: { address: 'guest-address', displayName: 'Me' },
      forgeHosting: {
        authKeys: { [HOST]: 'new-key' },
        signedIn: { service, forgeRpcUrl: HOST, email: 'me@example.com', credentialId: 'credential-1' },
        profile: profile('guest-address'),
      },
    });
    expect(state.hostProfile).toHaveBeenCalledWith({ forgeRpcUrl: HOST, signer: state.accounts.guest.signer, displayName: 'Me', authKey: 'new-key' });
    expect(state.lookup).not.toHaveBeenCalled();
  });

  it('preserves a legacy profile while enrolling its existing local identity', async () => {
    const existing = profile('guest-address');
    state.accounts.guest.forgeHosting = { authKeys: { [HOST]: 'old-key' }, profile: existing };
    await expect(signUp(registration)).resolves.toEqual({ isActiveAccount: true });
    expect(state.accounts.guest.forgeHosting.profile).toBe(existing);
    expect(state.hostProfile).not.toHaveBeenCalled();
    expect(importAccount).not.toHaveBeenCalled();
  });

  it('stays signed in after profile setup fails and retries with the same credential', async () => {
    state.hostProfile.mockRejectedValueOnce(new Error(`${HOST}/new-key`));
    await signUp(registration);
    expect(isSignedInAccount(state.accounts.guest)).toBe(true);
    await vi.waitFor(() => expect(useForgeProfileStore.getState().byAccount.guest).toBe('failed'));
    expect(getHostedProfile(state.accounts.guest)).toBeUndefined();

    await expect(createForgeProfile('guest')).resolves.toBe(true);
    expect(state.hostProfile).toHaveBeenCalledTimes(2);
    expect(state.hostProfile.mock.calls[1][0].authKey).toBe('new-key');
    expect(state.signUp).toHaveBeenCalledTimes(1);
    expect(getHostedProfile(state.accounts.guest)).toEqual(profile('guest-address'));
  });

  it('keeps a previously signed-out identity separate from a new registration', async () => {
    const previous = makeAccount('guest', { history: ['old-post'], forgeHosting: { signedOut: true, profile: profile('guest-address') } });
    state.accounts.guest = previous;
    await signUp(registration);
    expect(state.accounts.guest).toBe(previous);
    expect(state.activeAccountId).not.toBe('guest');
    const registered = state.accounts[state.activeAccountId];
    expect(state.signUp.mock.calls[0][0].accountPrivateKey).toBe(registered.signer.privateKey);
    expect(registered.signer.address).not.toBe('guest-address');
    expect(isSignedInAccount(registered)).toBe(true);
  });

  it.each(['signed out', 'another host'])('creates a separate local identity only after Forge accepts signup from an account on %s', async (prior) => {
    const previous = makeAccount('guest', {
      history: ['old-post'],
      forgeHosting: prior === 'signed out' ? { signedOut: true } : { signedIn: { forgeRpcUrl: 'wss://other.example' }, authKeys: { 'wss://other.example': 'other-key' } },
    });
    state.accounts.guest = previous;
    const signers = [1, 2, 3].map((id) => ({ address: `fresh-${id}`, privateKey: `fresh-key-${id}` }));
    for (const signer of signers) state.createSigner.mockResolvedValueOnce(signer);
    for (const error of [Object.assign(new Error('email taken'), { code: 'email_taken' }), new Error('connection lost')]) {
      state.signUp.mockRejectedValueOnce(error);
      await expect(signUp(registration)).rejects.toBe(error);
      expect(Object.keys(state.accounts)).toEqual(['guest']);
      expect(state.accounts.guest).toBe(previous);
      expect(state.activeAccountId).toBe('guest');
      expect(importAccount).not.toHaveBeenCalled();
    }

    await signUp(registration);
    expect(state.signUp.mock.calls.map(([body]) => body.accountPrivateKey)).toEqual(signers.map((signer) => signer.privateKey));
    expect(importAccount).toHaveBeenCalledOnce();
    expect(state.accounts.guest).toBe(previous);
    const created = state.accounts[state.activeAccountId];
    expect(created.signer).toEqual(signers[2]);
    expect(created).toMatchObject({ ethWalletDerivation: 'hkdf-v1', signerSeedExposed: false });
    expect(created.author.wallets.eth.address).toBe('wallet-for-fresh-key-3');
    await vi.waitFor(() => expect(getHostedProfile(state.accounts[created.id])?.address).toBe(signers[2].address));
  });

  it('detects host changes during signer preparation before registering or creating a local account', async () => {
    state.accounts.guest.forgeHosting = { signedOut: true };
    state.createSigner.mockImplementationOnce(async () => {
      state.host = 'wss://another.example';
      return { address: 'fresh-address', privateKey: 'fresh-key' };
    });
    await expect(signUp(registration)).rejects.toThrow('account changed');
    expect(importAccount).not.toHaveBeenCalled();
    expect(state.signUp).not.toHaveBeenCalled();
  });

  it('revokes the accepted credential and preserves the prior identity if the new local account cannot be created', async () => {
    const original = state.accounts.guest;
    original.forgeHosting = { signedOut: true };
    vi.mocked(importAccount).mockRejectedValueOnce(new Error('storage unavailable'));
    await expect(signUp(registration)).rejects.toThrow('registered but could not be saved');
    expect(state.signUp).toHaveBeenCalledOnce();
    expect(state.logOut).toHaveBeenCalledExactlyOnceWith(service, 'new-key');
    expect(Object.keys(state.accounts)).toEqual(['guest']);
    expect(state.accounts.guest).toBe(original);
    expect(state.activeAccountId).toBe('guest');
  });

  it('does not replace a selected account if the user switches while the server answers', async () => {
    state.accounts.other = makeAccount('other');
    state.signUp.mockImplementationOnce(async () => {
      state.activeAccountId = 'other';
      return { authKey: 'new-key' };
    });
    await expect(signUp(registration)).resolves.toEqual({ isActiveAccount: false });
    expect(state.activeAccountId).toBe('other');
    expect(isSignedInAccount(state.accounts.guest)).toBe(true);
    expect(state.accounts.other.forgeHosting).toBeUndefined();
  });

  it.each(['account', 'node'])('keeps a manual %s selection made while Forge registers a fresh signer', async (selection) => {
    state.accounts.guest.forgeHosting = { signedOut: true };
    state.accounts.other = makeAccount('other');
    state.signUp.mockImplementationOnce(async () => {
      if (selection === 'account') state.activeAccountId = 'other';
      else state.accounts.guest.pkcOptions = { pkcRpcClientsOptions: ['ws://localhost:9138'] };
      return { authKey: 'new-key' };
    });
    await expect(signUp(registration)).resolves.toEqual({ isActiveAccount: false });
    expect(state.activeAccountId).toBe(selection === 'account' ? 'other' : 'guest');
    expect(state.accounts.guest.forgeHosting).toEqual({ signedOut: true });
    expect(state.accounts.other.forgeHosting).toBeUndefined();
    const registered = Object.values(state.accounts).find((account) => account.signer?.address === 'generated-1');
    expect(isSignedInAccount(registered)).toBe(true);
    await vi.waitFor(() => expect(getHostedProfile(state.accounts[registered!.id])?.address).toBe('generated-1'));
  });

  it('preserves a safe server authentication error and the local identity on failed signup', async () => {
    const original = state.accounts.guest;
    const error = Object.assign(new Error('Email already registered.'), { code: 'email_taken' });
    state.signUp.mockRejectedValueOnce(error);
    await expect(signUp(registration)).rejects.toBe(error);
    expect(state.accounts.guest).toBe(original);
    expect(state.activeAccountId).toBe('guest');
    expect(state.hostProfile).not.toHaveBeenCalled();
  });

  it('keeps a registered key separate and revokes the new credential if saving signup fails', async () => {
    vi.mocked(setAccount).mockRejectedValueOnce(new Error('storage failure'));
    await expect(signUp(registration)).rejects.toThrow('registered but could not be saved');
    expect(state.accounts.guest.forgeHosting.signedOut).toBe(true);
    expect(isSignedInAccount(state.accounts.guest)).toBe(false);
    expect(state.hostProfile).not.toHaveBeenCalled();
    expect(state.logOut).toHaveBeenCalledExactlyOnceWith(service, 'new-key');
  });

  it('no longer counts a key as on this device only once a service accepted it, even if saving signup fails', async () => {
    state.accounts.guest.forgeHosting = { localIdentity: true, deviceOnly: true };
    vi.mocked(setAccount).mockRejectedValueOnce(new Error('storage failure'));
    await expect(signUp(registration)).rejects.toThrow('registered but could not be saved');
    expect(state.accounts.guest.forgeHosting).toEqual({ localIdentity: true, signedOut: true, authKeys: {} });
  });

  it('protects the existing account and does not send a service token to a user-selected node', async () => {
    state.accounts.guest.forgeHosting = signedIn();
    await expect(signUp(registration)).rejects.toThrow('already signed in');
    delete state.accounts.guest.forgeHosting;
    state.accounts.guest.pkcOptions = { pkcRpcClientsOptions: ['ws://localhost:9138'] };
    await signUp(registration);
    expect(state.signUp).toHaveBeenCalledOnce();
    expect(state.hostProfile).not.toHaveBeenCalled();
  });
});

describe.each(['signup', 'login'])('local signer import after %s', (flow) => {
  it('leaves the original account list intact after a failed signer write and adds one identity on retry', async () => {
    const original = state.accounts.guest;
    original.history = ['original post'];
    if (flow === 'signup') {
      original.forgeHosting = { signedOut: true };
      state.createSigner.mockResolvedValueOnce({ address: 'restored-address', privateKey: 'restored-key' });
    }
    const failure = new Error('signer write failed');
    vi.mocked(importAccount).mockRejectedValueOnce(failure);
    vi.mocked(setAccount).mockImplementationOnce(async (account) => {
      if (account.signer.address === 'restored-address' && !account.forgeHosting?.signedIn) throw failure;
      await saveAccount(account);
    });
    await expect(flow === 'signup' ? signUp(registration) : logIn(credentials)).rejects.toThrow(
      flow === 'signup' ? 'registered but could not be saved' : failure.message,
    );
    expect(Object.keys(state.accounts)).toEqual(['guest']);
    expect(state.activeAccountId).toBe('guest');
    expect(state.logOut).toHaveBeenCalledExactlyOnceWith(service, 'new-key');

    // The remote signup may already be accepted, so both flows recover by logging in.
    await logIn(credentials);
    expect(Object.keys(state.accounts)).toHaveLength(2);
    expect(state.accounts.guest).toBe(original);
    expect(state.accounts.guest.history).toEqual(['original post']);
    const restored = state.accounts[state.activeAccountId];
    expect(restored.signer).toEqual({ address: 'restored-address', privateKey: 'restored-key' });
    expect(restored.author.wallets.eth.address).toBe('wallet-for-restored-key');
    expect(restored.history).toBeUndefined();
  });
});

describe('logIn', () => {
  it('restores a cross-device signer separately, reads its real profile and restores its name', async () => {
    const guest = state.accounts.guest;
    state.lookup.mockResolvedValue({ profile: profile('restored-address'), title: ' Restored name ' });
    await logIn(credentials);
    const restored = state.accounts[state.activeAccountId];
    expect(restored.id).not.toBe('guest');
    expect(restored).toMatchObject({ ethWalletDerivation: 'hkdf-v1', signerSeedExposed: true });
    expect(restored.signer).toEqual({ address: 'restored-address', privateKey: 'restored-key' });
    expect(restored.author).toMatchObject({ address: 'restored-address', displayName: 'Restored name', wallets: { eth: { address: 'wallet-for-restored-key' } } });
    expect(restored.forgeHosting).toMatchObject({ profile: profile('restored-address'), signedIn: { service, forgeRpcUrl: HOST, email: 'me@example.com' } });
    expect(state.accounts.guest).toBe(guest);
    expect(state.createSigner).toHaveBeenCalledWith({ privateKey: 'restored-key', type: 'ed25519' });
    expect(state.lookup).toHaveBeenCalledWith({ forgeRpcUrl: HOST, authKey: 'new-key', address: 'restored-address' });
    expect(state.hostProfile).not.toHaveBeenCalled();
  });

  it('returns to an existing signer while preserving its history, profile and chosen display name', async () => {
    const existingProfile = { ...profile('restored-address'), createdAt: 0 };
    state.accounts.previous = makeAccount('previous', {
      signer: { address: 'restored-address', privateKey: 'restored-key' },
      author: { address: 'restored-address', displayName: 'Local name', wallets: { eth: { address: '0xexternal' } } },
      ethWalletDerivation: 'hkdf-v1',
      signerSeedExposed: false,
      history: ['old-post', 'old-vote'],
      forgeHosting: { signedOut: true, profile: existingProfile, authKeys: { 'wss://other.example': 'other-key' } },
    });
    state.lookup.mockResolvedValue({ profile: profile('restored-address'), title: 'Host title' });
    await logIn(credentials);
    expect(state.activeAccountId).toBe('previous');
    expect(state.accounts.previous.history).toEqual(['old-post', 'old-vote']);
    expect(state.accounts.previous).toMatchObject({
      author: { displayName: 'Local name', wallets: { eth: { address: '0xexternal' } } },
      ethWalletDerivation: 'hkdf-v1',
      signerSeedExposed: true,
    });
    expect(state.accounts.previous.forgeHosting).toMatchObject({ profile: existingProfile, authKeys: { [HOST]: 'new-key', 'wss://other.example': 'other-key' } });
    expect(state.accounts.previous.forgeHosting.signedOut).toBeUndefined();
    expect(importAccount).not.toHaveBeenCalled();
  });

  it.each(['absent', 'offline'])('does not fabricate or create a profile when lookup is %s and permits recovery', async (result) => {
    if (result === 'offline') state.lookup.mockRejectedValueOnce(new Error('offline'));
    await logIn(credentials);
    const account = state.accounts[state.activeAccountId];
    expect(isSignedInAccount(account)).toBe(true);
    expect(getHostedProfile(account)).toBeUndefined();
    expect(state.hostProfile).not.toHaveBeenCalled();
    expect(useForgeProfileStore.getState().byAccount[account.id]).toBe(result === 'offline' ? 'failed' : undefined);
    await expect(createForgeProfile(account.id)).resolves.toBe(true);
    expect(getHostedProfile(state.accounts[account.id])).toEqual(profile('restored-address'));
  });

  it('makes a previously cached profile retryable if the host confirms it is no longer running', async () => {
    await signUp(registration);
    await vi.waitFor(() => expect(getHostedProfile(state.accounts.guest)).toBeDefined());
    await logOut();
    state.createSigner.mockResolvedValueOnce(state.accounts.guest.signer);
    state.logIn.mockResolvedValueOnce({ authKey: 'next-session', privateKey: 'guest-key' });
    await logIn(credentials);
    expect(getHostedProfile(state.accounts.guest)).toBeUndefined();
    expect(useForgeProfileStore.getState().byAccount.guest).toBeUndefined();
    expect(state.hostProfile).toHaveBeenCalledOnce();
    await expect(createForgeProfile('guest')).resolves.toBe(true);
    expect(state.hostProfile).toHaveBeenCalledTimes(2);
  });

  it('keeps a cached profile if read-only remote lookup is temporarily unavailable', async () => {
    state.accounts.previous = makeAccount('previous', {
      signer: { address: 'restored-address', privateKey: 'restored-key' },
      forgeHosting: { signedOut: true, profile: profile('restored-address') },
    });
    state.lookup.mockRejectedValueOnce(new Error('offline'));
    await logIn(credentials);
    expect(getHostedProfile(state.accounts.previous)).toEqual(profile('restored-address'));
    expect(useForgeProfileStore.getState().byAccount.previous).toBeUndefined();
  });

  it('finishes login while profile lookup is pending and ignores its result after logout', async () => {
    let finishLookup!: (result: { profile: ReturnType<typeof profile> }) => void;
    state.lookup.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishLookup = resolve;
        }),
    );
    await logIn(credentials);
    expect(state.lookup).toHaveBeenCalledOnce();
    const accountId = state.activeAccountId;
    expect(isSignedInAccount(state.accounts[accountId])).toBe(true);
    await logOut();
    finishLookup({ profile: profile('restored-address') });
    await Promise.resolve();
    expect(getHostedProfile(state.accounts[accountId])).toBeUndefined();
  });

  it('keeps an explicit profile retry in progress if the background lookup fails', async () => {
    let rejectLookup!: (error: Error) => void;
    state.lookup.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectLookup = reject;
        }),
    );
    await logIn(credentials);
    const accountId = state.activeAccountId;
    let finishCreation!: (value: ReturnType<typeof profile>) => void;
    state.hostProfile.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishCreation = resolve;
        }),
    );
    const retry = createForgeProfile(accountId);
    rejectLookup(new Error('offline'));
    await Promise.resolve();
    expect(useForgeProfileStore.getState().byAccount[accountId]).toBe('creating');
    await expect(createForgeProfile(accountId)).resolves.toBe(false);
    finishCreation(profile('restored-address'));
    await expect(retry).resolves.toBe(true);
  });

  it('does not import or switch identities after bad credentials', async () => {
    const error = Object.assign(new Error('Invalid email or password.'), { code: 'invalid_login' });
    state.logIn.mockRejectedValueOnce(error);
    const original = state.accounts.guest;
    await expect(logIn(credentials)).rejects.toBe(error);
    expect(state.accounts.guest).toBe(original);
    expect(state.activeAccountId).toBe('guest');
    expect(importAccount).not.toHaveBeenCalled();
    expect(state.lookup).not.toHaveBeenCalled();
  });

  it('revokes the new credential without changing the selected account if it changed during authentication', async () => {
    state.accounts.other = makeAccount('other');
    state.logIn.mockImplementationOnce(async () => {
      state.activeAccountId = 'other';
      return { authKey: 'new-key', privateKey: 'restored-key' };
    });
    await expect(logIn(credentials)).rejects.toThrow('account changed');
    expect(state.activeAccountId).toBe('other');
    expect(importAccount).not.toHaveBeenCalled();
    expect(state.logOut).toHaveBeenCalledWith(service, 'new-key');
  });

  it('restores the durable signed-out record when login persistence writes the new credential and then rejects', async () => {
    const previous = { signedOut: true, authKeys: { 'wss://other.example': 'other-key' }, profile: profile('restored-address') };
    state.accounts.previous = makeAccount('previous', { signer: { address: 'restored-address', privateKey: 'restored-key' }, forgeHosting: previous });
    let durable = previous;
    vi.mocked(setAccount).mockImplementation(async (account) => {
      if (account.id === 'previous') {
        durable = structuredClone(account.forgeHosting);
        if (account.forgeHosting.signedIn) throw new Error('metadata save failed');
      }
      await saveAccount(account);
    });
    await expect(logIn(credentials)).rejects.toThrow('metadata save failed');
    expect(durable).toEqual(previous);
    expect(state.accounts.previous.forgeHosting).toEqual(previous);
    expect(state.activeAccountId).toBe('guest');
    expect(state.logOut).toHaveBeenCalledExactlyOnceWith(service, 'new-key');
  });

  it('restores the previous local session if activation fails and revokes only the new credential', async () => {
    const previousHosting = signedIn('previous-key', { profile: profile('restored-address') });
    state.accounts.previous = makeAccount('previous', { signer: { address: 'restored-address', privateKey: 'restored-key' }, forgeHosting: previousHosting });
    vi.mocked(setActiveAccount).mockRejectedValueOnce(new Error('save failed'));
    await expect(logIn(credentials)).rejects.toThrow('save failed');
    expect(state.activeAccountId).toBe('guest');
    expect(state.accounts.previous.forgeHosting).toEqual(previousHosting);
    expect(state.logOut).toHaveBeenCalledExactlyOnceWith(service, 'new-key');
    expect(state.lookup).not.toHaveBeenCalled();
  });
});

describe('continueWithoutEmail', () => {
  it.each([
    ['a new key', { browsingGuest: true }, { localIdentity: true, deviceOnly: true }],
    ['a restored key', { localIdentity: true }, { localIdentity: true }],
    ['a key whose sign-up could not be saved', { signedOut: true }, { signedOut: true, localIdentity: true }],
  ])('marks only a key no service can know as on this device only (%s)', async (_name, before, after) => {
    state.accounts.guest.forgeHosting = before;
    await continueWithoutEmail('Ada');
    expect(state.accounts.guest.author.displayName).toBe('Ada');
    expect(state.accounts.guest.forgeHosting).toEqual(after);
  });

  it('gives up a sign-up that still waits for its email code', async () => {
    state.accounts.guest.forgeHosting = { browsingGuest: true };
    state.signUp.mockRejectedValueOnce(Object.assign(new Error('verify'), { code: 'email_unverified' }));
    await expect(signUp(registration)).rejects.toThrow('verify');
    expect(state.accounts.guest.forgeHosting.pending).toMatchObject({ kind: 'signup' });
    await continueWithoutEmail('Ada');
    expect(state.accounts.guest.forgeHosting).toEqual({ localIdentity: true, deviceOnly: true });

    await signUp(registration);
    expect(state.signUp.mock.calls.map(([body]) => body.accountPrivateKey)).toEqual([state.accounts.guest.signer.privateKey, state.accounts.guest.signer.privateKey]);
    expect(isSignedInAccount(state.accounts.guest)).toBe(true);
  });

  it('signs up with a new key later when a service may already know this one', async () => {
    state.accounts.guest.forgeHosting = { signedOut: true };
    await continueWithoutEmail('Ada');
    state.createSigner.mockResolvedValueOnce({ address: 'fresh', privateKey: 'fresh-key' });
    await signUp(registration);
    expect(state.signUp.mock.calls[0][0].accountPrivateKey).toBe('fresh-key');
    expect(state.accounts.guest.signer.address).toBe('guest-address');
  });
});

describe('logOut', () => {
  it('goes back to the identity of someone who continued without email before logging in', async () => {
    state.accounts.guest.forgeHosting = signedIn();
    state.accounts.own = {
      ...state.accounts.guest,
      id: 'own',
      name: 'own',
      signer: { ...state.accounts.guest.signer, address: 'own-address' },
      forgeHosting: { localIdentity: true, deviceOnly: true },
    };
    await logOut();
    expect(state.activeAccountId).toBe('own');
    expect(Object.keys(state.accounts)).toEqual(['guest', 'own']);
    expect(state.accounts.own.forgeHosting).toEqual({ localIdentity: true, deviceOnly: true });
  });

  it.each(['create guest', 'save guest', 'activate guest', 'clear session'])('keeps the registered account signed in when local logout fails at %s', async (step) => {
    state.accounts.guest.forgeHosting = signedIn();
    const error = new Error('storage unavailable');
    if (step === 'create guest') state.createSigner.mockRejectedValueOnce(error);
    if (step === 'save guest') vi.mocked(importAccount).mockRejectedValueOnce(error);
    if (step === 'activate guest') vi.mocked(setActiveAccount).mockRejectedValueOnce(error);
    vi.mocked(setAccount).mockImplementation(async (account) => {
      if (step === 'clear session' && account.forgeHosting?.signedOut) throw error;
      await saveAccount(account);
    });
    await expect(logOut()).rejects.toBe(error);
    expect(state.activeAccountId).toBe('guest');
    expect(isSignedInAccount(state.accounts.guest)).toBe(true);
    expect(state.logOut).not.toHaveBeenCalled();
    if (step === 'save guest') expect(Object.keys(state.accounts)).toEqual(['guest']);
    vi.mocked(setAccount).mockImplementation(saveAccount);
    await logOut();
    expect(Object.keys(state.accounts)).toHaveLength(2);
    expect(state.accounts[state.activeAccountId].forgeHosting.browsingGuest).toBe(true);
    expect(state.activeAccountId).not.toBe('guest');
    expect(state.logOut).toHaveBeenCalledExactlyOnceWith(service, 'saved-key');
  });

  it('refuses a colliding guest signer without selecting or changing the registered identity', async () => {
    const original = state.accounts.guest;
    original.forgeHosting = signedIn();
    state.createSigner.mockResolvedValueOnce(original.signer);
    await expect(logOut()).rejects.toThrow('different signing key');
    expect(Object.keys(state.accounts)).toEqual(['guest']);
    expect(state.activeAccountId).toBe('guest');
    expect(state.accounts.guest).toBe(original);
    expect(isSignedInAccount(original)).toBe(true);
    expect(importAccount).not.toHaveBeenCalled();
    expect(state.logOut).not.toHaveBeenCalled();
  });

  it('restores both disk and memory before switching back when clearing logout writes the record and then rejects', async () => {
    const previous = signedIn('saved-key', { profile: profile('guest-address') });
    state.accounts.guest.forgeHosting = previous;
    let durable = previous;
    vi.mocked(setAccount).mockImplementation(async (account) => {
      if (account.id === 'guest') {
        durable = structuredClone(account.forgeHosting);
        if (account.forgeHosting.signedOut) throw new Error('metadata save failed');
      }
      await saveAccount(account);
    });
    await expect(logOut()).rejects.toThrow('metadata save failed');
    expect(durable).toEqual(previous);
    expect(state.accounts.guest.forgeHosting).toEqual(previous);
    expect(state.activeAccountId).toBe('guest');
    expect(state.logOut).not.toHaveBeenCalled();
  });

  it.each(['retry', 'new session', 'different active account'])('binds a guest-side logout retry to the interrupted session (%s)', async (next) => {
    state.accounts.guest.forgeHosting = signedIn();
    vi.mocked(setAccount).mockImplementation(async (account) => {
      if (account.forgeHosting?.signedOut) throw new Error('clear failed');
      await saveAccount(account);
    });
    vi.mocked(setActiveAccount).mockImplementation(async (name) => {
      if (name === state.accounts.guest.name) throw new Error('switch back failed');
      await activateAccount(name);
    });
    await expect(logOut()).rejects.toThrow('switch back failed');
    const pending = useGuestLogoutRecovery.getState().pending;
    expect(pending?.guestId).toBe(state.activeAccountId);
    expect(state.accountListeners.size).toBe(1);
    expect(state.activeAccountId).not.toBe('guest');
    vi.mocked(setAccount).mockImplementation(saveAccount);
    if (next === 'new session') state.accounts.guest.forgeHosting = signedIn('replacement-key');
    if (next === 'different active account') {
      state.accounts.other = makeAccount('other');
      state.activeAccountId = 'other';
    }
    for (const listener of state.accountListeners) listener();
    if (next !== 'retry') expect(useGuestLogoutRecovery.getState().pending).toBeUndefined();
    await pending!.retry();
    expect(useGuestLogoutRecovery.getState().pending).toBeUndefined();
    expect(state.accountListeners.size).toBe(0);
    if (next === 'retry') {
      expect(state.accounts.guest.forgeHosting.signedOut).toBe(true);
      expect(state.logOut).toHaveBeenCalledExactlyOnceWith(service, 'saved-key');
    } else {
      expect(isSignedInAccount(state.accounts.guest)).toBe(true);
      expect(state.logOut).not.toHaveBeenCalled();
    }
  });

  it('clears its session locally, keeps the old identity and profile, and creates a separate guest even when revocation is offline', async () => {
    const existingProfile = profile('guest-address');
    state.accounts.guest.history = ['old-post'];
    state.accounts.guest.forgeHosting = signedIn('saved-key', { profile: existingProfile, authKeys: { [HOST]: 'saved-key', 'wss://other.example': 'other-key' } });
    state.accounts.previous = makeAccount('previous', { forgeHosting: { signedOut: true }, history: ['separate-history'] });
    state.logOut.mockRejectedValueOnce(new Error('offline'));
    await expect(logOut()).resolves.toBeUndefined();
    expect(state.accounts.guest).toMatchObject({
      signer: { address: 'guest-address', privateKey: 'guest-key' },
      history: ['old-post'],
      forgeHosting: { signedOut: true, profile: existingProfile, authKeys: { 'wss://other.example': 'other-key' } },
    });
    expect(state.accounts.guest.forgeHosting.signedIn).toBeUndefined();
    expect(state.accounts.guest.forgeHosting.authKeys[HOST]).toBeUndefined();
    expect(state.activeAccountId).not.toBe('guest');
    expect(state.activeAccountId).not.toBe('previous');
    expect(isSignedInAccount(state.accounts[state.activeAccountId])).toBe(false);
    expect(state.logOut).toHaveBeenCalledWith(service, 'saved-key');
  });

  it('reuses a logout-created browsing guest across repeated login and logout without growing accounts', async () => {
    await signUp(registration);
    await logOut();
    const browsingId = state.activeAccountId;
    expect(state.accounts[browsingId].forgeHosting.browsingGuest).toBe(true);
    expect(state.accounts[browsingId]).toMatchObject({ ethWalletDerivation: 'hkdf-v1', signerSeedExposed: false });
    state.createSigner.mockResolvedValueOnce({ address: 'guest-address', privateKey: 'guest-key' });
    state.logIn.mockResolvedValueOnce({ authKey: 'login-key', privateKey: 'guest-key' });
    await logIn(credentials);
    expect(state.activeAccountId).toBe('guest');
    await logOut();
    expect(state.activeAccountId).toBe(browsingId);
    expect(Object.keys(state.accounts)).toHaveLength(2);
    expect(importAccount).toHaveBeenCalledTimes(1);
  });

  it('subsequent signup uses the new guest key and leaves signed-out histories intact', async () => {
    state.accounts.guest.forgeHosting = signedIn();
    await logOut();
    const guest = state.accounts[state.activeAccountId];
    await signUp(registration);
    expect(state.signUp.mock.calls[0][0].accountPrivateKey).toBe(guest.signer.privateKey);
    expect(state.signUp.mock.calls[0][0].accountPrivateKey).not.toBe('guest-key');
    expect(state.accounts.guest.forgeHosting.signedOut).toBe(true);
    expect(state.accounts.guest.forgeHosting.signedIn).toBeUndefined();
  });
});

describe.each(['lookup', 'hosting'])('%s persistence during logout', (source) => {
  it.each(['logout', 'profile'])('preserves session and profile state when the %s save begins first', async (first) => {
    const remote = Promise.withResolvers<ReturnType<typeof profile>>();
    if (source === 'lookup') state.lookup.mockReturnValueOnce(remote.promise.then((profile) => ({ profile })));
    else state.hostProfile.mockReturnValueOnce(remote.promise);

    await logIn(credentials);
    const account = state.accounts[state.activeAccountId];
    state.accounts.browsing = makeAccount('browsing', { forgeHosting: { browsingGuest: true } });
    const hosting = source === 'hosting' ? createForgeProfile(account.id) : undefined;

    const firstWrite = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    let saved = Promise.resolve();
    // The hooks enqueue whole snapshots and update the store only after writing each one.
    vi.mocked(setAccount).mockImplementation((snapshot) => {
      saved = saved.then(async () => {
        firstWrite.resolve();
        await resume.promise;
        await saveAccount(snapshot);
      });
      return saved;
    });

    const result = profile(account.signer.address);
    let logout: Promise<void>;
    if (first === 'logout') {
      logout = logOut();
      await firstWrite.promise;
      remote.resolve(result);
    } else {
      remote.resolve(result);
      await firstWrite.promise;
      logout = logOut();
    }
    // Let both operations reach the pending save before unblocking storage.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    resume.resolve();
    await logout;
    await hosting;
    await saved;

    const persisted = state.accounts[account.id];
    expect(persisted.forgeHosting.signedIn).toBeUndefined();
    expect(persisted.forgeHosting.authKeys[HOST]).toBeUndefined();
    expect(getHostedProfile(persisted)).toEqual(first === 'profile' ? result : undefined);
    expect(state.activeAccountId).toBe('browsing');
  });
});

describe('profile state races', () => {
  it('writes only the original account after a switch and preserves edits made while hosting', async () => {
    state.accounts.guest.forgeHosting = signedIn();
    state.accounts.other = makeAccount('other');
    state.hostProfile.mockImplementationOnce(async () => {
      state.activeAccountId = 'other';
      state.accounts.guest = { ...state.accounts.guest, author: { ...state.accounts.guest.author, displayName: 'Edited while hosting' } };
      return profile('guest-address');
    });
    await expect(createForgeProfile('guest')).resolves.toBe(true);
    expect(state.accounts.guest.author.displayName).toBe('Edited while hosting');
    expect(getHostedProfile(state.accounts.guest)).toEqual(profile('guest-address'));
    expect(state.accounts.other.forgeHosting).toBeUndefined();
    expect(state.activeAccountId).toBe('other');
  });

  it('does not let an old session clear a newer profile attempt after logout and login', async () => {
    state.accounts.guest.forgeHosting = signedIn();
    let finishOld!: (value: ReturnType<typeof profile>) => void;
    let finishNew!: (value: ReturnType<typeof profile>) => void;
    state.hostProfile.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishOld = resolve;
        }),
    );
    state.hostProfile.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishNew = resolve;
        }),
    );
    const oldAttempt = createForgeProfile('guest');
    await logOut();
    state.createSigner.mockResolvedValueOnce({ address: 'guest-address', privateKey: 'guest-key' });
    state.logIn.mockResolvedValueOnce({ authKey: 'login-key', privateKey: 'guest-key' });
    await logIn(credentials);
    const newAttempt = createForgeProfile('guest');
    expect(useForgeProfileStore.getState().byAccount.guest).toBe('creating');
    finishOld(profile('guest-address'));
    await expect(oldAttempt).resolves.toBe(false);
    expect(useForgeProfileStore.getState().byAccount.guest).toBe('creating');
    finishNew(profile('guest-address'));
    await expect(newAttempt).resolves.toBe(true);
    expect(useForgeProfileStore.getState().byAccount.guest).toBeUndefined();
  });

  it('does not save a late profile result after logout', async () => {
    state.accounts.guest.forgeHosting = signedIn();
    let finish!: (value: ReturnType<typeof profile>) => void;
    state.hostProfile.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const pending = createForgeProfile('guest');
    await logOut();
    finish(profile('guest-address'));
    await expect(pending).resolves.toBe(false);
    expect(getHostedProfile(state.accounts.guest)).toBeUndefined();
    expect(state.accounts.guest.forgeHosting.signedIn).toBeUndefined();
    expect(useForgeProfileStore.getState().byAccount.guest).toBeUndefined();
  });
});

describe('BSIP-26', () => {
  const pending = Object.assign(new Error('verification'), { code: 'email_unverified' });
  it('keeps the guest identity when correcting an unverified email at the same service', async () => {
    state.signUp.mockRejectedValueOnce(pending).mockRejectedValueOnce(pending);
    await expect(signUp(registration)).rejects.toBe(pending);
    await expect(signUp({ ...registration, email: 'corrected@example.com' })).rejects.toBe(pending);
    expect(state.signUp).toHaveBeenLastCalledWith(expect.objectContaining({ accountPrivateKey: 'guest-key' }));
    expect(state.accounts.guest.forgeHosting.pending.email).toBe('corrected@example.com');
    expect(state.activeAccountId).toBe('guest');
  });

  it('keeps a pending signup key and service until the verification code succeeds', async () => {
    state.signUp.mockRejectedValueOnce(pending);
    await expect(signUp(registration)).rejects.toBe(pending);
    expect(state.accounts.guest.forgeHosting.pending).toEqual({ service, email: 'me@example.com', kind: 'signup' });
    expect(isSignedInAccount(state.accounts.guest)).toBe(false);
    expect(state.hostProfile).not.toHaveBeenCalled();
    state.verify.mockResolvedValueOnce({ authKey: 'verified-token' });
    await signUp({ ...registration, code: '11223344' });
    expect(state.verify).toHaveBeenCalledWith({ ...credentials, service, accountPrivateKey: 'guest-key', code: '11223344' });
    expect(state.discover).toHaveBeenCalledOnce();
    expect(state.hostProfile.mock.calls[0][0].signer.address).toBe('guest-address');
    expect(state.accounts.guest.forgeHosting.pending).toBeUndefined();
    expect(JSON.stringify(state.accounts.guest.forgeHosting)).not.toContain(credentials.password);
  });
  it('uses the selected service, which need not offer a node', async () => {
    const custom = { host: 'other.test', api: 'https://api.other.test/accounts' };
    state.discover.mockResolvedValueOnce(custom);
    await logIn({ ...credentials, hostName: 'other.test' });
    expect(state.discover).toHaveBeenCalledWith('other.test');
    expect(state.logIn).toHaveBeenCalledWith({ ...credentials, service: custom });
    const account = state.accounts[state.activeAccountId];
    expect(isSignedInAccount(account)).toBe(true);
    expect(getProfileHost(account)).toBeUndefined();
    expect(state.lookup).not.toHaveBeenCalled();
    await logOut();
    expect(state.logOut).toHaveBeenCalledWith(custom, 'new-key');
  });
  it('does not silently replace a prior signer for the same service and email even after logout', async () => {
    await signUp(registration);
    await logOut();
    const guest = state.activeAccountId;
    await expect(logIn(credentials)).rejects.toBeInstanceOf(AccountKeyMismatch);
    expect(state.activeAccountId).toBe(guest);
    expect(exportBareKey('guest')).toBe('guest-key');
    expect(state.logOut).toHaveBeenCalledTimes(2);
    state.createSigner.mockResolvedValueOnce({ address: 'unexpected-address', privateKey: 'different-key' });
    await expect(
      logIn({ ...credentials, acceptedKeyChange: new AccountKeyMismatch('guest', 'restored-address', service.host, 'me@example.com') }),
    ).rejects.toBeInstanceOf(AccountKeyMismatch);
    expect(state.activeAccountId).toBe(guest);
    await logIn({ ...credentials, acceptedKeyChange: new AccountKeyMismatch('guest', 'restored-address', service.host, 'me@example.com') });
    expect(state.accounts[state.activeAccountId].signer.address).toBe('restored-address');
    expect(exportBareKey('guest')).toBe('guest-key');
    const replacement = state.activeAccountId;
    await logOut();
    await logIn(credentials);
    expect(state.activeAccountId).toBe(replacement);
    await logOut();
    state.createSigner.mockResolvedValueOnce({ address: 'third-address', privateKey: 'third-key' });
    await expect(logIn(credentials)).rejects.toMatchObject({ earlierAccountId: replacement });
  });

  it('transfers only the confirmed service and email, preserving unrelated bindings and the previous signer', async () => {
    const bindings = { [service.host]: 'other@example.com', 'other.host': 'me@example.com' };
    state.accounts.guest.forgeHosting = { bindings, pending: { service, email: 'me@example.com', kind: 'credentials' } };
    await expect(logIn(credentials)).rejects.toMatchObject({ earlierAccountId: 'guest' });
    await logIn({ ...credentials, acceptedKeyChange: new AccountKeyMismatch('guest', 'restored-address', service.host, 'me@example.com') });
    expect(state.accounts.guest.forgeHosting.bindings).toEqual(bindings);
    expect(state.accounts.guest.forgeHosting.pending).toBeUndefined();
    expect(exportBareKey('guest')).toBe('guest-key');
    await logOut();
    await logIn(credentials);
  });

  it.each(['binding save', 'activation'])('keeps the original key binding when replacement %s fails', async (step) => {
    const previous = { signedOut: true, bindings: { [service.host]: 'me@example.com' } };
    state.accounts.guest.forgeHosting = previous;
    if (step === 'activation') vi.mocked(setActiveAccount).mockRejectedValueOnce(new Error('save failed'));
    else
      vi.mocked(setAccount).mockImplementation(async (account) => {
        await saveAccount(account);
        if (account.id === 'guest' && !account.forgeHosting.bindings?.[service.host]) throw new Error('save failed');
      });
    await expect(logIn({ ...credentials, acceptedKeyChange: new AccountKeyMismatch('guest', 'restored-address', service.host, 'me@example.com') })).rejects.toThrow(
      'save failed',
    );
    expect(state.activeAccountId).toBe('guest');
    expect(state.accounts.guest.forgeHosting).toEqual(previous);
    expect(state.logOut).toHaveBeenCalledExactlyOnceWith(service, 'new-key');
    await expect(logIn(credentials)).rejects.toMatchObject({ earlierAccountId: 'guest' });
  });

  it('can finish deletion after a reload when the provider confirms the key has no account', async () => {
    await signUp(registration);
    state.remove.mockRejectedValueOnce({ code: 'invalid_mfa' }).mockRejectedValueOnce({ code: 'no_account' });
    await expect(removeAccount('000000')).rejects.toMatchObject({ code: 'invalid_mfa' });
    expect(state.accounts.guest.forgeHosting.signedIn).toBeDefined();
    await removeAccount();
    const account = state.accounts.guest;
    expect(account.forgeHosting.signedIn).toBeUndefined();
    expect(account.forgeHosting.authKeys[HOST]).toBeUndefined();
    expect(account.forgeHosting.bindings[service.host]).toBeUndefined();
    expect(account.signer.privateKey).toBe('guest-key');
  });

  it('retries local cleanup after a successful deletion without deleting twice', async () => {
    await signUp(registration);
    vi.mocked(setActiveAccount).mockRejectedValueOnce(new Error('could not activate'));
    await expect(removeAccount()).rejects.toThrow('could not activate');
    await removeAccount();
    expect(state.remove).toHaveBeenCalledOnce();
    expect(state.accounts.guest.forgeHosting.signedIn).toBeUndefined();
  });

  it('does not leave a revoked replacement credential on disk after a late write failure', async () => {
    await signUp(registration);
    state.change.mockResolvedValueOnce({ authKey: 'replacement' });
    vi.mocked(setAccount).mockImplementationOnce(async (account) => {
      await saveAccount(account);
      throw new Error('storage failed');
    });
    await expect(changeCredentials(credentials)).rejects.toThrow('saved remotely');
    expect(state.accounts.guest.forgeHosting.authKeys[HOST]).toBeUndefined();
    expect(state.accounts.guest.forgeHosting.signedIn).toBeUndefined();
    expect(state.logOut).toHaveBeenCalledWith(service, 'replacement');
  });

  it('keeps the old login active until a credentials change verifies and deletes using the account key', async () => {
    await signUp(registration);
    state.change.mockRejectedValueOnce(pending);
    const change = { ...credentials, email: 'changed@example.com' };
    await expect(changeCredentials({ ...change, mfaCode: '000777' })).rejects.toBe(pending);
    expect(state.accounts.guest.forgeHosting.signedIn.email).toBe('me@example.com');
    expect(state.change).toHaveBeenCalledWith({ ...change, service, mfaCode: '000777', accountPrivateKey: 'guest-key' });
    state.verify.mockResolvedValueOnce({ authKey: 'replaced' });
    await changeCredentials({ ...change, code: 'verifyme' });
    expect(state.verify).toHaveBeenCalledWith({ ...change, service, accountPrivateKey: 'guest-key', code: 'verifyme' });
    expect(JSON.stringify(state.accounts.guest.forgeHosting)).not.toContain('000777');
    expect(state.accounts.guest.forgeHosting.authKeys[HOST]).toBe('replaced');
    expect(state.accounts.guest.forgeHosting.signedIn.email).toBe(change.email);
    await removeAccount('ABC-1234');
    expect(state.remove).toHaveBeenCalledWith(service, 'guest-key', 'ABC-1234');
    expect(state.accounts.guest.forgeHosting.signedIn).toBeUndefined();
    expect(state.accounts.guest.signer.privateKey).toBe('guest-key');
  });
  it.each([
    { ethWalletDerivation: 'legacy', signerSeedExposed: true, address: '0xlegacy' },
    { ethWalletDerivation: 'hkdf-v1', signerSeedExposed: true, address: '0xrotated' },
    { ethWalletDerivation: 'hkdf-v1', signerSeedExposed: false, address: '0xexternal' },
  ])('marks an imported signer and preserves its saved wallet $address', async ({ ethWalletDerivation, signerSeedExposed, address }) => {
    const author = { address: 'restored-address', wallets: { eth: { address, signature: { signature: 'saved-proof' } } } };
    state.accounts.previous = makeAccount('previous', {
      signer: { address: 'restored-address', privateKey: 'my-backup-key=' },
      author,
      ethWalletDerivation,
      signerSeedExposed,
    });
    await importBareKey('my-backup-key=');
    expect(state.activeAccountId).toBe('previous');
    expect(state.accounts.previous).toMatchObject({ author, ethWalletDerivation, signerSeedExposed: true, forgeHosting: { localIdentity: true } });
    expect(getEthWalletFromPkcPrivateKey).not.toHaveBeenCalled();
    expect(importAccount).not.toHaveBeenCalled();
    expect(state.discover).not.toHaveBeenCalled();
  });
  it('imports without contacting a provider, hosts independently and restores the same identity by proof', async () => {
    await importBareKey('my-backup-key=');
    const id = state.activeAccountId;
    expect(exportBareKey(id)).toBe('my-backup-key');
    expect(state.accounts[id]).toMatchObject({ ethWalletDerivation: 'hkdf-v1', signerSeedExposed: true });
    expect(getProfileHost(state.accounts[id])).toBeUndefined();
    expect(state.discover).not.toHaveBeenCalled();
    await setOwnNode(id, { url: 'wss://own.test', authKey: 'own-key' });
    expect(state.accounts[id].pkcOptions.pkcRpcClientsOptions).toEqual(['wss://own.test/own-key']);
    await createForgeProfile(id);
    expect(state.hostProfile).toHaveBeenCalledWith(expect.objectContaining({ forgeRpcUrl: 'wss://own.test', authKey: 'own-key', feedOnly: true }));
    state.change.mockResolvedValueOnce({ authKey: 'service-token' });
    await changeCredentials({ ...credentials, hostName: 'host.example' });
    expect(state.change).toHaveBeenCalledWith({ ...credentials, service, accountPrivateKey: 'my-backup-key=' });
    expect(state.lookup).toHaveBeenCalledWith({ forgeRpcUrl: 'wss://own.test', authKey: 'own-key', address: 'restored-address' });
    await expect(setOwnNode(id, { url: 'wss://own.test', authKey: 'service-token' })).rejects.toThrow();
    expect(getProfileHost(state.accounts[id])).toBe('wss://own.test');
    await setOwnNode(id);
    expect(getProfileHost(state.accounts[id])).toBe(HOST);
  });
});

it('borrows only the active transport and never falls back to another account while loading', () => {
  const pkc = { createSigner: vi.fn() };
  state.accounts = { current: { pkc, signer: { address: 'private' } } as unknown as Account };
  state.activeAccountId = 'current';
  expect(getActiveTransport()).toBe(pkc);
  state.activeAccountId = 'loading';
  expect(getActiveTransport()).toBeUndefined();
});
