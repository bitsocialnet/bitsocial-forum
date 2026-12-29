import { getEthWalletFromPkcPrivateKey, importAccount, setAccount, setActiveAccount, type Account } from '@bitsocial/bitsocial-react-hooks';
import accountsStore from '@bitsocial/bitsocial-react-hooks/dist/stores/accounts/accounts-store.js';
import { create } from 'zustand';
import {
  changeForgeCredentials,
  deleteForgeAccount,
  discoverAccountService,
  normalizeBareKey,
  verifyForgeAccount,
  type AccountService,
  getForgeAccountErrorCode as getForgeRequestErrorCode,
  logInOnForge,
  logOutOnForge,
  normalizeEmail,
  signUpOnForge,
  type ForgeSignIn,
} from '../lib/forge-account';
import { getForgeRpcUrl, lookupForgeProfile, type ForgeProfileSigner } from '../lib/forge-profile';
import { getTurnstileToken } from '../lib/forge-turnstile';
import { queueAccountWrite } from './forge-account-write';
import {
  createForgeProfile,
  getHostedProfile,
  getProfileConnection,
  getProfileHost,
  isSignedInAccount,
  readForgeHosting,
  resetForgeProfileProgress,
  setForgeProfileProgress,
  useForgeProfileStore,
  type ForgeHosting,
  type ForgeSignedIn,
} from './use-forge-profile-store';

class RegistrationSaveError extends Error {}
export class AccountKeyMismatch extends Error {
  constructor(
    readonly earlierAccountId: string,
    readonly replacementAddress: string,
    readonly host: string,
    readonly email: string,
  ) {
    super('This login restores a different account key.');
  }
}
type LoginDetails = { email: string; password: string; hostName?: string; mfaCode?: string };
type Verification = { code?: string };
export const defaultServiceHost = () => {
  const url = getForgeRpcUrl();
  return url ? new URL(url).host : '';
};
const findBinding = (service: AccountService, email: string) =>
  Object.values(getAccounts()).find((account) => {
    const hosting = readForgeHosting(account);
    return hosting.bindings?.[service.host] === email || (hosting.pending?.service.host === service.host && hosting.pending.email === email);
  });
export const exportBareKey = (id: string) => {
  const key = getAccounts()[id]?.signer?.privateKey;
  if (!key) throw accountChanged();
  return normalizeBareKey(key).replace(/=+$/, '');
};
export const getForgeAccountErrorCode = (error: unknown) => (error instanceof RegistrationSaveError ? 'registered_not_saved' : getForgeRequestErrorCode(error));
export { isSignedInAccount } from './use-forge-profile-store';

const getAccounts = (): Record<string, Account> => accountsStore.getState().accounts ?? {};
const getActiveAccount = (): Account | undefined => getAccounts()[accountsStore.getState().activeAccountId ?? ''];
export const getActiveTransport = () => getActiveAccount()?.pkc;
export const getActiveHosting = () => readForgeHosting(getActiveAccount());
export const activeIdentity = () => {
  const account = getActiveAccount();
  const session = readForgeHosting(account).signedIn;
  return session ? getForgeSessionKey(account!.id, session) : account?.id;
};

// Compare the canonical host during verification even if a user typed mixed case or a URL.
const matchesHost = (host: string, input: string) => {
  try {
    if (input.toLowerCase() === host) return true;
    return new URL(input.includes('://') ? input : 'https://' + input).host === host;
  } catch {
    return false;
  }
};
const accountChanged = () => new Error('The active account changed. Please try again.');

// Authentication mutates a single local session at a time, including when two views call an action.
let changingSession = false;
const changeSession = async <T>(operation: (release: () => void) => Promise<T>): Promise<T> => {
  if (changingSession) throw new Error('An account request is already in progress.');
  changingSession = true;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    changingSession = false;
  };
  try {
    return await operation(release);
  } finally {
    release();
  }
};

const requireAccount = () => {
  const account = getActiveAccount();
  if (!account?.id || !account.signer?.privateKey) throw new Error('The account is not ready. Please reload and try again.');
  return account;
};

const currentAccount = (accountId: string, address: string) => {
  const account = getAccounts()[accountId];
  if (account?.signer?.address !== address) throw accountChanged();
  return account;
};

const findAccountForSigner = (address: string) => Object.values(getAccounts()).find((account) => account.signer?.address === address);

const createFreshSigner = async (account: Account): Promise<ForgeProfileSigner> => {
  if (!account.pkc?.createSigner) throw new Error('The account is not ready. Please reload and try again.');
  const signer = await account.pkc.createSigner();
  if (!signer?.address || !signer.privateKey || findAccountForSigner(signer.address)) throw new Error('Could not generate a different signing key.');
  return signer;
};

const createAccountForSigner = async (signer: ForgeProfileSigner & { shortAddress?: string }, source: 'signup' | 'guest' | 'restore'): Promise<Account> => {
  const eth = await getEthWalletFromPkcPrivateKey(signer.privateKey);
  // Import writes this signer from the start and assigns the new local account its own ID.
  const account = {
    id: crypto.randomUUID(),
    name: `Account ${signer.shortAddress ?? signer.address}`,
    version: getActiveAccount()?.version,
    ethWalletDerivation: 'hkdf-v1',
    // Only locally generated signers are known never to have served as legacy wallet keys.
    signerSeedExposed: source === 'restore',
    createdAt: Math.floor(Date.now() / 1000),
    signer,
    author: { address: signer.address, ...(eth ? { wallets: { eth } } : {}) },
    ...(source === 'guest' && { forgeHosting: { browsingGuest: true } }),
  };
  await importAccount(JSON.stringify({ account }));
  const imported = findAccountForSigner(signer.address);
  if (!imported) throw new Error('Could not restore this account on the device.');
  return imported;
};

const createBrowsingGuest = async (account: Account) => createAccountForSigner(await createFreshSigner(account), 'guest');

// Someone who continued without email before logging in goes back to that identity; no other control reaches it.
const findBrowsingGuest = (accountId: string) =>
  Object.values(getAccounts()).find((account) => account.id !== accountId && readForgeHosting(account).deviceOnly) ??
  Object.values(getAccounts()).find((account) => {
    const hosting = readForgeHosting(account);
    return (
      account.id !== accountId &&
      hosting.browsingGuest &&
      !hosting.ownNode &&
      !hosting.localIdentity &&
      !hosting.pending &&
      !hosting.signedIn &&
      !hosting.signedOut &&
      !hosting.profile &&
      !Object.keys(hosting.authKeys ?? {}).length
    );
  });

const tokenSlot = (service: AccountService) => service.node ?? service.api;
const withSession = (hosting: ForgeHosting, service: AccountService, email: string, session: ForgeSignIn): ForgeHosting => {
  const { signedOut: _signedOut, browsingGuest: _browsingGuest, deviceOnly: _deviceOnly, pending: _pending, ...rest } = hosting;
  const host = tokenSlot(service);
  return {
    ...rest,
    bindings: { ...hosting.bindings, [service.host]: normalizeEmail(email) },
    authKeys: { ...hosting.authKeys, [host]: session.authKey },
    signedIn: {
      service,
      forgeRpcUrl: host,
      email: normalizeEmail(email),
      ...(session.credentialId ? { credentialId: session.credentialId } : {}),
      signedInAt: Date.now(),
    },
  };
};

const revoke = async (service: AccountService, authKey: string) => {
  await logOutOnForge(service, authKey).catch(() => {});
};

const savePending = async (account: Account, pending: NonNullable<ForgeHosting['pending']>) =>
  setAccount({ ...account, forgeHosting: { ...readForgeHosting(account), pending } });

export const signUp = (
  { email, password, displayName, hostName, code }: LoginDetails & Verification & { displayName: string },
  preparation?: { signal: AbortSignal; onRegistering: () => void },
): Promise<{ isActiveAccount: boolean }> =>
  changeSession(async () => {
    const active = requireAccount();
    if (isSignedInAccount(active)) throw new Error('This account is already signed in.');
    const initialHost = getProfileHost(active);
    const normalized = normalizeEmail(email);
    const pending = readForgeHosting(active).pending;
    const target = hostName?.trim() || defaultServiceHost();
    const retry = pending?.kind === 'signup' && pending.email === normalized && matchesHost(pending.service.host, target);
    if (code && !retry) throw accountChanged();
    const service = retry ? pending.service : await discoverAccountService(hostName?.trim() || getForgeRpcUrl() || '', preparation?.signal);
    preparation?.signal.throwIfAborted();
    const siteKey = service.antispam?.type === 'turnstile' ? service.antispam.sitekey : undefined;
    const turnstileToken = !code && siteKey ? await getTurnstileToken(siteKey, preparation?.signal) : undefined;
    preparation?.signal.throwIfAborted();
    if (getActiveAccount()?.id !== active.id) throw accountChanged();
    preparation?.onRegistering();
    const previousHosting = readForgeHosting(currentAccount(active.id, active.signer.address));
    const correctingEmail = previousHosting.pending?.kind === 'signup' && previousHosting.pending.service.host === service.host;
    const needsNewIdentity = !retry && Boolean(previousHosting.signedOut || previousHosting.signedIn || (previousHosting.pending && !correctingEmail));
    const signer: ForgeProfileSigner = needsNewIdentity ? await createFreshSigner(active) : active.signer;
    if (getActiveAccount()?.id !== active.id || getProfileHost(currentAccount(active.id, active.signer.address)) !== initialHost) throw accountChanged();
    let session: ForgeSignIn;
    try {
      session = code
        ? await verifyForgeAccount({ service, email, password, code, accountPrivateKey: signer.privateKey })
        : await signUpOnForge({ service, email, password, accountPrivateKey: signer.privateKey, turnstileToken });
    } catch (error) {
      // Keep the exact signer until verification. Never persist a password or an auth secret.
      if (getForgeRequestErrorCode(error) === 'email_unverified') {
        await queueAccountWrite(async () => {
          const current = needsNewIdentity ? await createAccountForSigner(signer, 'signup') : currentAccount(active.id, signer.address);
          await savePending(current, { service, email: normalized, kind: 'signup' });
          if (needsNewIdentity && getActiveAccount()?.id === active.id) await setActiveAccount(current.name);
        });
      }
      throw error;
    }
    let accountId: string;
    try {
      accountId = await queueAccountWrite(async () => {
        const current = needsNewIdentity ? await createAccountForSigner(signer, 'signup') : currentAccount(active.id, signer.address);
        const registered = { ...current, author: { ...current.author, displayName: displayName.trim() } };
        await persistSession(registered, service, email, session, async () => {
          const selected = getActiveAccount();
          if (needsNewIdentity && selected?.id === active.id && selected?.signer?.address === active.signer.address && getProfileHost(selected) === initialHost) {
            await setActiveAccount(currentAccount(current.id, signer.address).name);
          }
        });
        return current.id;
      });
    } catch {
      await revoke(service, session.authKey);
      throw new RegistrationSaveError('The account was registered but could not be saved on this device. Log in to recover it.');
    }
    void createForgeProfile(accountId);
    const selected = getActiveAccount();
    return { isActiveAccount: selected?.id === accountId && isSignedInAccount(selected) };
  });

const restoreSession = async (accountId: string, address: string, host: string, attemptedKey: string | undefined, previous: ForgeHosting) => {
  const current = currentAccount(accountId, address);
  const hosting = readForgeHosting(current);
  // A rejected save can already be durable even when the hooks still expose the previous account.
  const visibleKey = hosting.authKeys?.[host];
  if (visibleKey !== attemptedKey && visibleKey !== previous.authKeys?.[host]) return;
  // The service accepted this key, so it is no longer on this device only.
  const { signedIn: _signedIn, signedOut: _signedOut, browsingGuest: _browsingGuest, deviceOnly: _deviceOnly, bindings: _bindings, pending: _pending, ...rest } = hosting;
  const authKeys = { ...hosting.authKeys };
  if (previous.authKeys?.[host]) authKeys[host] = previous.authKeys[host];
  else delete authKeys[host];
  await setAccount({
    ...current,
    forgeHosting: {
      ...rest,
      authKeys,
      ...(previous.bindings ? { bindings: previous.bindings } : {}),
      ...(previous.pending ? { pending: previous.pending } : {}),
      ...(previous.signedIn ? { signedIn: previous.signedIn } : {}),
      ...(!previous.signedIn ? { signedOut: true } : {}),
    },
  });
};

// Keep activation and its rollback in the same local write as credential persistence.
const persistSession = async (account: Account, service: AccountService, email: string, session: ForgeSignIn, activate: () => Promise<void>) => {
  const previous = readForgeHosting(account);
  try {
    await setAccount({ ...account, forgeHosting: withSession(previous, service, email, session) });
    await activate();
  } catch (error) {
    await restoreSession(account.id, account.signer.address, tokenSlot(service), session.authKey, previous).catch(() => {});
    throw error;
  }
};

// Move only the accepted login. Keep the old signer and its other providers intact.
// This runs inside persistSession so either save or activation failing restores both accounts.
const replaceBinding = async (earlier: Account, host: string, email: string, activate: () => Promise<void>) => {
  const current = currentAccount(earlier.id, earlier.signer.address);
  const previous = readForgeHosting(current);
  const hosting = { ...previous };
  if (hosting.bindings?.[host] === email) {
    hosting.bindings = { ...hosting.bindings };
    delete hosting.bindings[host];
  }
  if (hosting.pending?.service.host === host && hosting.pending.email === email) delete hosting.pending;
  try {
    await setAccount({ ...current, forgeHosting: hosting });
    await activate();
  } catch (error) {
    await setAccount({ ...currentAccount(earlier.id, earlier.signer.address), forgeHosting: previous });
    throw error;
  }
};

/** Login only reads the remote profile; an absent or unfinished profile remains explicitly retryable. */
const restoreProfile = async (accountId: string, address: string, host: string, authKey: string) => {
  const session = readForgeHosting(getAccounts()[accountId]).signedIn;
  const matchesSession = (account: Account | undefined) =>
    account?.signer?.address === address &&
    readForgeHosting(account).signedIn?.signedInAt === session?.signedInAt &&
    readForgeHosting(account).signedIn?.credentialId === session?.credentialId &&
    isSignedInAccount(account) &&
    getProfileConnection(account)?.forgeRpcUrl === host &&
    getProfileConnection(account)?.authKey === authKey;
  const cachedAtLogin = getHostedProfile(getAccounts()[accountId]);
  try {
    const found = await lookupForgeProfile({ forgeRpcUrl: host, authKey, address });
    await queueAccountWrite(async () => {
      const current = getAccounts()[accountId];
      if (!matchesSession(current)) return;
      if (!found) {
        // A retry can finish while lookup is in flight. Only invalidate the profile cached before lookup.
        if (cachedAtLogin?.forgeRpcUrl === host && getHostedProfile(current) === cachedAtLogin) {
          const { profile: _profile, ...hosting } = readForgeHosting(current);
          await setAccount({ ...current, forgeHosting: hosting });
        }
        return;
      }
      const title = found.title?.trim();
      await setAccount({
        ...current,
        ...(title && !current.author?.displayName ? { author: { ...current.author, displayName: title } } : {}),
        forgeHosting: {
          ...readForgeHosting(current),
          profile: cachedAtLogin?.forgeRpcUrl !== host && getHostedProfile(current) === cachedAtLogin ? found.profile : (getHostedProfile(current) ?? found.profile),
        },
      });
    });
  } catch {
    const current = getAccounts()[accountId];
    if (matchesSession(current) && !getHostedProfile(current) && !useForgeProfileStore.getState().byAccount[accountId]) {
      setForgeProfileProgress(accountId, 'failed');
    }
  }
};

export const logIn = ({ email, password, hostName, mfaCode, acceptedKeyChange }: LoginDetails & { acceptedKeyChange?: AccountKeyMismatch }): Promise<void> =>
  changeSession(async () => {
    const active = requireAccount();
    const service = await discoverAccountService(hostName?.trim() || getForgeRpcUrl() || '');
    if (!active.pkc?.createSigner) throw new Error('The account is not ready. Please reload and try again.');
    const session = await logInOnForge({ service, email, password, ...(mfaCode && { mfaCode }) });
    let target: Account;
    try {
      if (getActiveAccount()?.id !== active.id) throw accountChanged();
      currentAccount(active.id, active.signer.address);
      const signer = await active.pkc.createSigner({ privateKey: session.privateKey, type: 'ed25519' });
      target = await queueAccountWrite(async () => {
        if (getActiveAccount()?.id !== active.id) throw accountChanged();
        const normalized = normalizeEmail(email);
        const earlier = findBinding(service, normalized);
        if (earlier && earlier.signer.address !== signer.address) {
          if (
            !acceptedKeyChange ||
            acceptedKeyChange.earlierAccountId !== earlier.id ||
            acceptedKeyChange.replacementAddress !== signer.address ||
            acceptedKeyChange.host !== service.host ||
            acceptedKeyChange.email !== normalized
          ) {
            throw new AccountKeyMismatch(earlier.id, signer.address, service.host, normalized);
          }
        }
        const account = findAccountForSigner(signer.address) ?? (await createAccountForSigner(signer, 'restore'));
        const activate = async () => {
          if (getActiveAccount()?.id !== active.id) throw accountChanged();
          await setActiveAccount(currentAccount(account.id, signer.address).name);
        };
        // BSIP-26 supplies no wallet history. Mark even a known signer without changing its saved wallet.
        await persistSession({ ...account, signerSeedExposed: true }, service, email, session, () =>
          earlier && earlier.id !== account.id ? replaceBinding(earlier, service.host, normalized, activate) : activate(),
        );
        return account;
      });
    } catch (error) {
      await revoke(service, session.authKey);
      throw error;
    }
    resetForgeProfileProgress(target.id);
    const connection = getProfileConnection(getAccounts()[target.id]);
    if (connection) void restoreProfile(target.id, target.signer.address, connection.forgeRpcUrl, connection.authKey);
  });

/** Posts with the key already on this device, without an account service. It does not sync, so sign-up comes first. */
export const continueWithoutEmail = (displayName: string) =>
  changeSession(async () => {
    const active = requireAccount();
    if (isSignedInAccount(active)) throw new Error('This account is already signed in.');
    await queueAccountWrite(async () => {
      if (getActiveAccount()?.id !== active.id) throw accountChanged();
      const account = currentAccount(active.id, active.signer.address);
      const { browsingGuest: _guest, ...hosting } = readForgeHosting(account);
      // This gives up a sign-up that still waits for its email code. No login exists for it yet.
      if (hosting.pending?.kind === 'signup') delete hosting.pending;
      // A restored key, or one whose sign-up could not be saved here, may be known to a service. The latter stays
      // marked as signed out, so that a later sign-up registers a new key.
      const deviceOnly = !hosting.localIdentity && !hosting.signedOut;
      await setAccount({
        ...account,
        author: { ...account.author, displayName },
        forgeHosting: { ...hosting, localIdentity: true, ...(deviceOnly ? { deviceOnly } : {}) },
      });
    });
  });

export const importBareKey = (backup: string) =>
  changeSession(async () => {
    const active = requireAccount();
    const signer = await active.pkc.createSigner({ type: 'ed25519', privateKey: normalizeBareKey(backup) });
    await queueAccountWrite(async () => {
      if (getActiveAccount()?.id !== active.id) throw accountChanged();
      const account = findAccountForSigner(signer.address) ?? (await createAccountForSigner(signer, 'restore'));
      const { signedOut: _signedOut, browsingGuest: _guest, deviceOnly: _deviceOnly, ...hosting } = readForgeHosting(account);
      await setAccount({ ...account, signerSeedExposed: true, forgeHosting: { ...hosting, localIdentity: true } });
      if (getActiveAccount()?.id !== active.id) throw accountChanged();
      await setActiveAccount(account.name);
    });
  });

export const changeCredentials = ({ email, password, hostName, code, mfaCode }: LoginDetails & Verification) =>
  changeSession(async () => {
    const account = requireAccount();
    const { signedIn, localIdentity, pending } = readForgeHosting(account);
    if (!signedIn && !localIdentity) throw accountChanged();
    const normalized = normalizeEmail(email);
    const retry =
      pending?.kind === 'credentials' &&
      pending.email === normalized &&
      matchesHost(pending.service.host, signedIn?.service.host ?? hostName?.trim() ?? defaultServiceHost());
    if (code && !retry) throw accountChanged();
    const service = signedIn?.service ?? (retry ? pending.service : await discoverAccountService(hostName?.trim() || getForgeRpcUrl() || ''));
    let session: ForgeSignIn;
    try {
      session = code
        ? await verifyForgeAccount({ service, email, password, code, accountPrivateKey: account.signer.privateKey })
        : await changeForgeCredentials({ service, email, password, accountPrivateKey: account.signer.privateKey, ...(mfaCode && { mfaCode }) });
    } catch (error) {
      if (getForgeRequestErrorCode(error) === 'email_unverified') {
        await queueAccountWrite(() => savePending(currentAccount(account.id, account.signer.address), { service, email: normalized, kind: 'credentials' }));
      }
      throw error;
    }
    try {
      await queueAccountWrite(async () => {
        const current = currentAccount(account.id, account.signer.address);
        const previous = readForgeHosting(current);
        try {
          await setAccount({ ...current, forgeHosting: withSession(previous, service, email, session) });
        } catch (error) {
          // The remote change revoked the old credential. A rejected local write may already
          // have persisted the replacement, which we're about to revoke as well.
          const host = tokenSlot(service);
          const repair = withSession(previous, service, email, session);
          delete repair.signedIn;
          delete repair.pending;
          if (repair.authKeys) delete repair.authKeys[host];
          await setAccount({ ...current, forgeHosting: { ...repair, signedOut: true } });
          throw error;
        }
      });
    } catch {
      await revoke(service, session.authKey);
      throw new RegistrationSaveError('The new credentials were saved remotely.');
    }
    resetForgeProfileProgress(account.id);
    const connection = getProfileConnection(getAccounts()[account.id]);
    if (connection) void restoreProfile(account.id, account.signer.address, connection.forgeRpcUrl, connection.authKey);
  });

// Deletion can succeed before local guest activation. Retrying that session only finishes cleanup.
const deletedSessions = new Set<string>();

export const removeAccount = (mfaCode?: string) =>
  changeSession(async (release) => {
    const account = requireAccount();
    const { signedIn } = readForgeHosting(account);
    if (!signedIn) throw accountChanged();
    const sessionKey = getForgeSessionKey(account.id, signedIn);
    if (!deletedSessions.has(sessionKey)) {
      try {
        await deleteForgeAccount(signedIn.service, account.signer.privateKey, mfaCode);
      } catch (error) {
        // A reload can lose the in-memory marker after remote deletion but before local cleanup.
        if (getForgeAccountErrorCode(error) !== 'no_account') throw error;
      }
      deletedSessions.add(sessionKey);
    }
    release();
    await endSession(account);
  });

export const getForgeSessionKey = (accountId: string, session: ForgeSignedIn) =>
  JSON.stringify([accountId, session.forgeRpcUrl, session.credentialId ?? session.signedInAt]);

type GuestLogoutRecovery = { guestId: string; sessionKey: string; retry: () => Promise<void> };
export const useGuestLogoutRecovery = create<{ pending?: GuestLogoutRecovery; retrying: boolean }>(() => ({ retrying: false }));
let stopWatchingRecovery: (() => void) | undefined;

function keepGuestLogoutRetry(guestId: string, sessionKey: string, matches: () => boolean, resume: () => Promise<void>) {
  stopWatchingRecovery?.();
  let inFlight: Promise<void> | undefined;
  const pending: GuestLogoutRecovery = { guestId, sessionKey, retry };

  function forgetIfStale() {
    if (useGuestLogoutRecovery.getState().pending !== pending || matches()) return;
    stopWatchingRecovery?.();
    stopWatchingRecovery = undefined;
    useGuestLogoutRecovery.setState({ pending: undefined, retrying: false });
  }

  function retry(): Promise<void> {
    forgetIfStale();
    if (useGuestLogoutRecovery.getState().pending !== pending) return Promise.resolve();
    if (!inFlight) {
      useGuestLogoutRecovery.setState({ retrying: true });
      inFlight = resume().finally(() => {
        inFlight = undefined;
        forgetIfStale();
        if (useGuestLogoutRecovery.getState().pending === pending) useGuestLogoutRecovery.setState({ retrying: false });
      });
    }
    return inFlight;
  }

  useGuestLogoutRecovery.setState({ pending, retrying: false });
  // Release the closure, including the old credential, as soon as either identity changes.
  stopWatchingRecovery = accountsStore.subscribe(forgetIfStale);
  forgetIfStale();
}

export const logOut = (): Promise<void> => endSession(getActiveAccount());

const endSession = (account: Account | undefined): Promise<void> => {
  const hosting = readForgeHosting(account);
  const session = hosting.signedIn;
  if (!account || !session) return Promise.resolve();
  const sessionKey = getForgeSessionKey(account.id, session);
  const deleted = deletedSessions.has(sessionKey);
  const {
    id,
    signer: { address },
  } = account;
  const host = session.forgeRpcUrl;
  const authKey = hosting.authKeys?.[host];

  const matchesSession = () => {
    const original = getAccounts()[id];
    const hosting = readForgeHosting(original);
    return (
      original?.signer?.address === address &&
      hosting.signedIn?.forgeRpcUrl === host &&
      hosting.signedIn.signedInAt === session.signedInAt &&
      hosting.authKeys?.[host] === authKey
    );
  };
  const matchesGuest = (guestId: string) => {
    const active = getActiveAccount();
    const { browsingGuest, deviceOnly } = readForgeHosting(active);
    return active?.id === guestId && Boolean(browsingGuest || deviceOnly);
  };

  const attempt = (retryGuestId?: string): Promise<void> =>
    changeSession(async (release) => {
      const cleared = await queueAccountWrite(async () => {
        if (!matchesSession() || (retryGuestId && !matchesGuest(retryGuestId))) return false;

        const guest = retryGuestId ? getAccounts()[retryGuestId] : (findBrowsingGuest(id) ?? (await createBrowsingGuest(currentAccount(id, address))));
        const switchToGuest = getActiveAccount()?.id === id;
        if (switchToGuest) await setActiveAccount(guest.name);
        const current = currentAccount(id, address);
        const previous = readForgeHosting(current);
        const { signedIn: _signedIn, ...rest } = previous;
        const authKeys = { ...rest.authKeys };
        delete authKeys[host];
        if (deleted) {
          rest.bindings = { ...rest.bindings };
          delete rest.bindings[session.service.host];
          delete rest.pending;
        }
        try {
          await setAccount({ ...current, forgeHosting: { ...rest, authKeys, signedOut: true } });
        } catch (error) {
          try {
            await restoreSession(id, address, host, undefined, previous);
            if ((switchToGuest || retryGuestId) && getActiveAccount()?.id === guest.id) await setActiveAccount(current.name);
          } catch (recoveryError) {
            if (matchesGuest(guest.id)) {
              keepGuestLogoutRetry(
                guest.id,
                getForgeSessionKey(id, session),
                () => matchesSession() && matchesGuest(guest.id),
                () => attempt(guest.id),
              );
            }
            throw recoveryError;
          }
          throw error;
        }
        resetForgeProfileProgress(id);
        return true;
      });
      release();
      if (cleared) deletedSessions.delete(sessionKey);
      if (cleared && authKey && !deleted) await revoke(session.service, authKey);
    });
  return attempt();
};
