import { createAccount, getEthWalletFromPkcPrivateKey, setAccount, setActiveAccount, type Account } from '@bitsocial/bitsocial-react-hooks';
import accountsStore from '@bitsocial/bitsocial-react-hooks/dist/stores/accounts/accounts-store.js';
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
} from './use-forge-profile-store';

class RegistrationSaveError extends Error {}
export const getForgeAccountErrorCode = (error: unknown) => (error instanceof RegistrationSaveError ? 'registered_not_saved' : getForgeRequestErrorCode(error));
export { isSignedInAccount } from './use-forge-profile-store';

const getAccounts = (): Record<string, Account> => accountsStore.getState().accounts ?? {};
const getActiveAccount = (): Account | undefined => getAccounts()[accountsStore.getState().activeAccountId ?? ''];
const accountChanged = () => new Error('The active account changed. Please try again.');
const PROFILE_SETUP_ERROR = 'The profile could not be set up. Please retry from your profile.';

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

/** Generated accounts are kept separately, so replacing a signer never transfers another identity's history. */
const createGuest = async (forBrowsing = false): Promise<Account> => {
  const before = new Set(Object.keys(getAccounts()));
  await createAccount();
  const created = Object.values(getAccounts()).find((account) => !before.has(account.id));
  if (!created) throw new Error('Could not create an account on this device.');
  if (!forBrowsing) return created;
  await setAccount({ ...created, forgeHosting: { ...readForgeHosting(created), browsingGuest: true } });
  return currentAccount(created.id, created.signer.address);
};

const createAccountForSigner = async (signer: ForgeProfileSigner): Promise<Account> => {
  const eth = await getEthWalletFromPkcPrivateKey(signer.privateKey);
  const generated = await createGuest();
  // A proof from the temporary account would authorize a different signing key.
  await setAccount({ ...generated, signer, author: { address: signer.address, ...(eth ? { wallets: { eth } } : {}) } });
  return currentAccount(generated.id, signer.address);
};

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

export type SignUpResult = { profileError?: string };

export const signUp = (
  { email, password, displayName }: { email: string; password: string; displayName: string },
  preparation?: { signal: AbortSignal; onRegistering: () => void },
): Promise<SignUpResult> =>
  changeSession(async (release) => {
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
    if (needsNewIdentity && !active.pkc?.createSigner) throw new Error('The account is not ready. Please reload and try again.');
    const signer: ForgeProfileSigner = needsNewIdentity ? await active.pkc.createSigner() : active.signer;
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
    release();
    const created = await createForgeProfile(accountId);
    return created ? {} : { profileError: PROFILE_SETUP_ERROR };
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
        const account = Object.values(getAccounts()).find((candidate) => candidate.signer?.address === signer.address) ?? (await createAccountForSigner(signer));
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

export class RecoverableLogoutError extends Error {
  constructor(readonly retry: () => Promise<void>) {
    super('Could not finish logging out. Try again.');
  }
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

  const attempt = (retryGuestId?: string): Promise<void> =>
    changeSession(async (release) => {
      const cleared = await queueAccountWrite(async () => {
        const original = getAccounts()[id];
        const active = getActiveAccount();
        const originalHosting = readForgeHosting(original);
        if (
          original?.signer?.address !== address ||
          originalHosting.signedIn?.forgeRpcUrl !== host ||
          originalHosting.signedIn?.signedInAt !== session.signedInAt ||
          originalHosting.authKeys?.[host] !== authKey
        )
          return false;
        if (retryGuestId && (active?.id !== retryGuestId || !readForgeHosting(active).browsingGuest)) return false;

        const guest = retryGuestId ? getAccounts()[retryGuestId] : (findBrowsingGuest(id) ?? (await createGuest(true)));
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
            if (getActiveAccount()?.id === guest.id) throw new RecoverableLogoutError(() => attempt(guest.id));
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
