import { setAccount, type Account } from '@bitsocial/bitsocial-react-hooks';
import accountsStore from '@bitsocial/bitsocial-react-hooks/dist/stores/accounts/accounts-store.js';
import { create } from 'zustand';
import { queueAccountWrite } from './forge-account-write';
import { getForgeRpcUrl, hostProfileOnForge, type ForgeProfile } from '../lib/forge-profile';

export type ForgeSignedIn = { forgeRpcUrl: string; email: string; credentialId?: string; signedInAt: number };
export type ForgeHosting = {
  authKeys?: Record<string, string>;
  profile?: ForgeProfile;
  signedIn?: ForgeSignedIn;
  // A registered identity stays separate from guests even if its profile setup failed.
  signedOut?: boolean;
  browsingGuest?: boolean;
};
type CreationState = 'creating' | 'failed';
const creationAttempts = new Map<string, symbol>();

// Credentials and profile metadata travel with the Bitsocial account; only progress is transient.
export const useForgeProfileStore = create<{ byAccount: Record<string, CreationState | undefined> }>(() => ({ byAccount: {} }));

export const readForgeHosting = (account?: Account): ForgeHosting => account?.forgeHosting ?? {};

export const getHostedProfile = (account?: Account): ForgeProfile | undefined => {
  const profile = readForgeHosting(account).profile;
  return profile?.address && profile.address === account?.signer?.address ? profile : undefined;
};

// A guest still has an available default host; authentication is checked separately.
export const getProfileHost = (account?: Account) =>
  account?.id && account.signer?.address && !account.pkcOptions?.pkcRpcClientsOptions?.length ? getForgeRpcUrl() : undefined;

export const isSignedInAccount = (account?: Account): boolean => {
  const host = getProfileHost(account);
  const { signedIn, authKeys } = readForgeHosting(account);
  return Boolean(host && signedIn?.forgeRpcUrl === host && authKeys?.[host]);
};

export const setForgeProfileProgress = (accountId: string, progress: CreationState | undefined) =>
  useForgeProfileStore.setState(({ byAccount }) => ({ byAccount: { ...byAccount, [accountId]: progress } }));

export const resetForgeProfileProgress = (accountId: string) => {
  creationAttempts.delete(accountId);
  setForgeProfileProgress(accountId, undefined);
};

/** Only a host-bound email/password session may create or resume a profile. */
export async function createForgeProfile(accountId: string): Promise<boolean> {
  const account = accountsStore.getState().accounts[accountId];
  const forgeRpcUrl = getProfileHost(account);
  if (!account || !forgeRpcUrl || !isSignedInAccount(account)) return false;
  if (getHostedProfile(account)) return true;
  if (useForgeProfileStore.getState().byAccount[accountId] === 'creating') return false;

  const signer = account.signer;
  const hosting = readForgeHosting(account);
  const authKey = hosting.authKeys![forgeRpcUrl];
  const signedInAt = hosting.signedIn!.signedInAt;
  const stillSignedIn = (current?: Account) =>
    current?.signer?.address === signer.address &&
    isSignedInAccount(current) &&
    readForgeHosting(current).authKeys?.[forgeRpcUrl] === authKey &&
    readForgeHosting(current).signedIn?.signedInAt === signedInAt;

  const attempt = Symbol();
  creationAttempts.set(accountId, attempt);
  const ownsProgress = () => creationAttempts.get(accountId) === attempt;
  setForgeProfileProgress(accountId, 'creating');
  try {
    const profile = await hostProfileOnForge({
      forgeRpcUrl,
      signer,
      displayName: account.author?.displayName?.trim() || undefined,
      authKey,
    });
    return await queueAccountWrite(async () => {
      const current = accountsStore.getState().accounts[accountId];
      // Logging out during the request must not restore its credential or mark a new session ready.
      if (!ownsProgress() || !stillSignedIn(current)) return false;
      if (profile.address !== signer.address || profile.forgeRpcUrl !== forgeRpcUrl) throw new Error('The host returned a different profile.');
      await setAccount({ ...current, forgeHosting: { ...readForgeHosting(current), profile } });
      setForgeProfileProgress(accountId, undefined);
      return true;
    });
  } catch {
    // RPC failures may include credential URLs; the view supplies a localized retry message.
    if (ownsProgress() && stillSignedIn(accountsStore.getState().accounts[accountId])) setForgeProfileProgress(accountId, 'failed');
    return false;
  } finally {
    if (ownsProgress()) {
      creationAttempts.delete(accountId);
      if (!stillSignedIn(accountsStore.getState().accounts[accountId])) setForgeProfileProgress(accountId, undefined);
    }
  }
}
