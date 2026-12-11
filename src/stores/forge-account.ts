import { getEthWalletFromPkcPrivateKey, importAccount, setAccount, setActiveAccount, type Account } from '@bitsocial/bitsocial-react-hooks';
import accountsStore from '@bitsocial/bitsocial-react-hooks/dist/stores/accounts/accounts-store.js';
import { create } from 'zustand';
import { getForgeAccountErrorCode as getForgeRequestErrorCode, logInOnForge, logOutOnForge, normalizeEmail, signUpOnForge, type ForgeSignIn } from '../lib/forge-account';
import { lookupForgeProfile, type ForgeProfileSigner } from '../lib/forge-profile';
import { getTurnstileToken } from '../lib/forge-turnstile';
import { queueAccountWrite } from './forge-account-write';
import {
  createForgeProfile,
  getHostedProfile,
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
export const getForgeAccountErrorCode = (error: unknown) => (error instanceof RegistrationSaveError ? 'registered_not_saved' : getForgeRequestErrorCode(error));
export { isSignedInAccount } from './use-forge-profile-store';

const getAccounts = (): Record<string, Account> => accountsStore.getState().accounts ?? {};
const getActiveAccount = (): Account | undefined => getAccounts()[accountsStore.getState().activeAccountId ?? ''];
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
  const host = getProfileHost(account);
  if (!host) throw new Error('Account sign-in is unavailable for this node.');
  return { account, host };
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

const createAccountForSigner = async (signer: ForgeProfileSigner & { shortAddress?: string }, forgeHosting?: { browsingGuest: true }): Promise<Account> => {
  const eth = await getEthWalletFromPkcPrivateKey(signer.privateKey);
  // Import writes this signer from the start and assigns the new local account its own ID.
  const account = {
    id: crypto.randomUUID(),
    name: `Account ${signer.shortAddress ?? signer.address}`,
    version: getActiveAccount()?.version,
    createdAt: Math.floor(Date.now() / 1000),
    signer,
    author: { address: signer.address, ...(eth ? { wallets: { eth } } : {}) },
    ...(forgeHosting && { forgeHosting }),
  };
  await importAccount(JSON.stringify({ account }));
  const imported = findAccountForSigner(signer.address);
  if (!imported) throw new Error('Could not restore this account on the device.');
  return imported;
};

const createBrowsingGuest = async (account: Account) => createAccountForSigner(await createFreshSigner(account), { browsingGuest: true });

const findBrowsingGuest = (accountId: string) =>
  Object.values(getAccounts()).find((account) => {
    const hosting = readForgeHosting(account);
    return (
      account.id !== accountId &&
      getProfileHost(account) &&
      hosting.browsingGuest &&
      !hosting.signedIn &&
      !hosting.signedOut &&
      !hosting.profile &&
      !Object.keys(hosting.authKeys ?? {}).length
    );
  });

const withSession = (hosting: ForgeHosting, host: string, email: string, session: ForgeSignIn): ForgeHosting => {
  const { signedOut: _signedOut, browsingGuest: _browsingGuest, ...rest } = hosting;
  return {
    ...rest,
    authKeys: { ...hosting.authKeys, [host]: session.authKey },
    signedIn: {
      forgeRpcUrl: host,
      email: normalizeEmail(email),
      ...(session.credentialId ? { credentialId: session.credentialId } : {}),
      signedInAt: Date.now(),
    },
  };
};

const revoke = async (host: string, authKey: string) => {
  await logOutOnForge(host, authKey).catch(() => {});
};

export const signUp = (
  { email, password, displayName }: { email: string; password: string; displayName: string },
  preparation?: { signal: AbortSignal; onRegistering: () => void },
): Promise<{ isActiveAccount: boolean }> =>
  changeSession(async () => {
    const { account: active, host } = requireAccount();
    if (isSignedInAccount(active)) throw new Error('This account is already signed in.');
    const siteKey = import.meta.env.VITE_FORGE_RPC_TURNSTILE_SITEKEY?.trim();
    const turnstileToken = siteKey ? await getTurnstileToken(siteKey, preparation?.signal) : undefined;
    preparation?.signal.throwIfAborted();
    if (getActiveAccount()?.id !== active.id) throw accountChanged();
    preparation?.onRegistering();
    // A previous registered identity must never be enrolled under a second email address.
    const previousHosting = readForgeHosting(currentAccount(active.id, active.signer.address));
    const needsNewIdentity = Boolean(previousHosting.signedOut || previousHosting.signedIn);
    const signer: ForgeProfileSigner = needsNewIdentity ? await createFreshSigner(active) : active.signer;
    if (getActiveAccount()?.id !== active.id || getProfileHost(currentAccount(active.id, active.signer.address)) !== host) throw accountChanged();
    const session = await signUpOnForge({
      forgeRpcUrl: host,
      email,
      password,
      accountPrivateKey: signer.privateKey,
      displayName: displayName.trim(),
      turnstileToken,
    });
    let accountId: string;
    try {
      accountId = await queueAccountWrite(async () => {
        const current = needsNewIdentity ? await createAccountForSigner(signer) : currentAccount(active.id, signer.address);
        const registered = { ...current, author: { ...current.author, displayName: displayName.trim() } };
        await persistSession(registered, host, email, session, async () => {
          // A manually selected account stays selected while the original identity finishes setup.
          const selected = getActiveAccount();
          if (needsNewIdentity && selected?.id === active.id && selected?.signer?.address === active.signer.address && getProfileHost(selected) === host) {
            await setActiveAccount(currentAccount(current.id, signer.address).name);
          }
        });
        return current.id;
      });
    } catch {
      await revoke(host, session.authKey);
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
  const { signedIn: _signedIn, signedOut: _signedOut, browsingGuest: _browsingGuest, ...rest } = hosting;
  const authKeys = { ...hosting.authKeys };
  if (previous.authKeys?.[host]) authKeys[host] = previous.authKeys[host];
  else delete authKeys[host];
  await setAccount({
    ...current,
    forgeHosting: {
      ...rest,
      authKeys,
      ...(previous.signedIn ? { signedIn: previous.signedIn } : {}),
      ...(!previous.signedIn ? { signedOut: true } : {}),
    },
  });
};

// Keep activation and its rollback in the same local write as credential persistence.
const persistSession = async (account: Account, host: string, email: string, session: ForgeSignIn, activate: () => Promise<void>) => {
  const previous = readForgeHosting(account);
  try {
    await setAccount({ ...account, forgeHosting: withSession(previous, host, email, session) });
    await activate();
  } catch (error) {
    await restoreSession(account.id, account.signer.address, host, session.authKey, previous).catch(() => {});
    throw error;
  }
};

/** Login only reads the remote profile; an absent or unfinished profile remains explicitly retryable. */
const restoreProfile = async (accountId: string, address: string, host: string, authKey: string) => {
  const matchesSession = (account: Account | undefined) =>
    account?.signer?.address === address && readForgeHosting(account).signedIn?.forgeRpcUrl === host && readForgeHosting(account).authKeys?.[host] === authKey;
  const cachedAtLogin = getHostedProfile(getAccounts()[accountId]);
  try {
    const found = await lookupForgeProfile({ forgeRpcUrl: host, authKey, address });
    await queueAccountWrite(async () => {
      const current = getAccounts()[accountId];
      if (!matchesSession(current)) return;
      if (!found) {
        // A retry can finish while lookup is in flight. Only invalidate the profile cached before lookup.
        if (cachedAtLogin && getHostedProfile(current) === cachedAtLogin) {
          const { profile: _profile, ...hosting } = readForgeHosting(current);
          await setAccount({ ...current, forgeHosting: hosting });
        }
        return;
      }
      const title = found.title?.trim();
      await setAccount({
        ...current,
        ...(title && !current.author?.displayName ? { author: { ...current.author, displayName: title } } : {}),
        forgeHosting: { ...readForgeHosting(current), profile: getHostedProfile(current) ?? found.profile },
      });
    });
  } catch {
    const current = getAccounts()[accountId];
    if (matchesSession(current) && !getHostedProfile(current) && !useForgeProfileStore.getState().byAccount[accountId]) {
      setForgeProfileProgress(accountId, 'failed');
    }
  }
};

export const logIn = ({ email, password }: { email: string; password: string }): Promise<void> =>
  changeSession(async () => {
    const { account: active, host } = requireAccount();
    if (!active.pkc?.createSigner) throw new Error('The account is not ready. Please reload and try again.');
    const session = await logInOnForge({ forgeRpcUrl: host, email, password });
    let target: Account;
    try {
      if (getActiveAccount()?.id !== active.id) throw accountChanged();
      currentAccount(active.id, active.signer.address);
      const signer = await active.pkc.createSigner({ privateKey: session.privateKey, type: 'ed25519' });
      target = await queueAccountWrite(async () => {
        if (getActiveAccount()?.id !== active.id) throw accountChanged();
        const account = findAccountForSigner(signer.address) ?? (await createAccountForSigner(signer));
        if (getProfileHost(account) !== host) throw new Error('Account sign-in is unavailable for this node.');
        await persistSession(account, host, email, session, async () => {
          if (getActiveAccount()?.id !== active.id) throw accountChanged();
          await setActiveAccount(currentAccount(account.id, signer.address).name);
        });
        return account;
      });
    } catch (error) {
      await revoke(host, session.authKey);
      throw error;
    }
    resetForgeProfileProgress(target.id);
    void restoreProfile(target.id, target.signer.address, host, session.authKey);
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

export const logOut = (): Promise<void> => {
  const account = getActiveAccount();
  const hosting = readForgeHosting(account);
  const session = hosting.signedIn;
  if (!account || !session) return Promise.resolve();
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
    return active?.id === guestId && getProfileHost(active) === host && Boolean(readForgeHosting(active).browsingGuest);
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
      if (cleared && authKey) await revoke(host, authKey);
    });
  return attempt();
};
