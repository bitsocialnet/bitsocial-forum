import { setAccount, type Account } from '@bitsocial/bitsocial-react-hooks';
import accountsStore from '@bitsocial/bitsocial-react-hooks/dist/stores/accounts/accounts-store.js';
import { create } from 'zustand';
import { queueAccountWrite } from './forge-account-write';
import type { AccountService } from '../lib/forge-account';
import { getForgeRpcUrl, hostProfileOnForge, normalizeForgeRpcUrl, type ForgeProfile } from '../lib/forge-profile';

export type ForgeSignedIn = { service: AccountService; forgeRpcUrl: string; email: string; credentialId?: string; signedInAt: number };
export type ForgeHosting = {
  authKeys?: Record<string, string>;
  profile?: ForgeProfile;
  signedIn?: ForgeSignedIn;
  // Remember service bindings after logout to detect an unexpected replacement key.
  bindings?: Record<string, string>;
  pending?: { service: AccountService; email: string; kind: 'signup' | 'credentials' };
  localIdentity?: boolean;
  // A local identity whose owner continued without email. Unlike a restored key, no service can know it.
  deviceOnly?: boolean;
  ownNode?: { url: string; authKey: string; previousOptions: Account['pkcOptions'] };
  // A registered identity stays separate from guests even if its profile setup failed.
  signedOut?: boolean;
  browsingGuest?: boolean;
};
type CreationState = 'creating' | 'failed';
const creationAttempts = new Map<string, symbol>();

// Credentials and profile metadata travel with the Bitsocial account; only progress is transient.
export const useForgeProfileStore = create<{ byAccount: Record<string, CreationState | undefined> }>(() => ({ byAccount: {} }));

export const readForgeHosting = (account?: Account): ForgeHosting => {
  const hosting: ForgeHosting = account?.forgeHosting ?? {};
  if (!hosting.signedIn || hosting.signedIn.service) return hosting;
  // Preview sessions have no BSIP-26 service binding. Preserve the signer, require a fresh login.
  const { signedIn, ...rest } = hosting;
  const authKeys = { ...rest.authKeys };
  delete authKeys[signedIn.forgeRpcUrl];
  return { ...rest, authKeys, signedOut: true };
};

export const getHostedProfile = (account?: Account): ForgeProfile | undefined => {
  const profile = readForgeHosting(account).profile;
  return profile?.address && profile.address === account?.signer?.address ? profile : undefined;
};

// Account service and hosting are separate. A service can offer sign-in without a node.
export const getProfileHost = (account?: Account) => {
  if (!account?.id || !account.signer?.address) return undefined;
  const { ownNode, signedIn, localIdentity } = readForgeHosting(account);
  if (ownNode) return ownNode.url;
  if ((localIdentity && !signedIn) || account.pkcOptions?.pkcRpcClientsOptions?.length) return undefined;
  return signedIn?.service ? signedIn.service.node : getForgeRpcUrl();
};

export const isSignedInAccount = (account?: Account): boolean => {
  const { signedIn, authKeys } = readForgeHosting(account);
  return Boolean(signedIn?.service && authKeys?.[signedIn.forgeRpcUrl]);
};

export const getProfileConnection = (account?: Account) => {
  const { ownNode, signedIn, authKeys } = readForgeHosting(account);
  if (ownNode) return { forgeRpcUrl: ownNode.url, authKey: ownNode.authKey };
  if (!signedIn?.service?.node || getProfileHost(account) !== signedIn.service.node) return;
  const authKey = authKeys?.[signedIn.forgeRpcUrl];
  if (authKey) return { forgeRpcUrl: signedIn.service.node, authKey };
};

export const setOwnNode = (accountId: string, node?: { url: string; authKey: string }) =>
  queueAccountWrite(async () => {
    const { activeAccountId, accounts } = accountsStore.getState();
    const account = accounts[accountId];
    if (!account || accountId !== activeAccountId) throw new Error('The active account changed.');
    const hosting: ForgeHosting = { ...readForgeHosting(account) };
    const { ownNode } = hosting;
    delete hosting.ownNode;
    if (!node && !ownNode) return;
    const previousOptions = ownNode ? ownNode.previousOptions : account.pkcOptions;
    if (node) {
      const url = normalizeForgeRpcUrl(node.url);
      if (!/^[A-Za-z0-9_-]+$/.test(node.authKey) || Object.values(hosting.authKeys ?? {}).includes(node.authKey)) {
        throw new Error('Use a separate node key.');
      }
      // PKC signs publications locally. The remote node receives the signed pubsub message.
      hosting.ownNode = { url, authKey: node.authKey, previousOptions };
    }
    const pkcOptions = hosting.ownNode ? { pkcRpcClientsOptions: [hosting.ownNode.url + '/' + hosting.ownNode.authKey] } : previousOptions;
    await setAccount({ ...account, pkcOptions, forgeHosting: hosting });
    resetForgeProfileProgress(accountId);
  });

export const setForgeProfileProgress = (accountId: string, progress: CreationState | undefined) =>
  useForgeProfileStore.setState(({ byAccount }) => ({ byAccount: { ...byAccount, [accountId]: progress } }));

export const resetForgeProfileProgress = (accountId: string) => {
  creationAttempts.delete(accountId);
  setForgeProfileProgress(accountId, undefined);
};

export async function createForgeProfile(accountId: string, rotate = false): Promise<boolean> {
  const account = accountsStore.getState().accounts[accountId];
  const connection = getProfileConnection(account);
  if (!account || !connection) return false;
  const { forgeRpcUrl, authKey } = connection;
  const existing = getHostedProfile(account);
  if (existing && !rotate) return existing.forgeRpcUrl === forgeRpcUrl;
  if (useForgeProfileStore.getState().byAccount[accountId] === 'creating') return false;

  const signer = account.signer;
  const signedInAt = readForgeHosting(account).signedIn?.signedInAt;
  const stillSignedIn = (current?: Account) =>
    current?.signer?.address === signer.address &&
    getProfileConnection(current)?.forgeRpcUrl === forgeRpcUrl &&
    getProfileConnection(current)?.authKey === authKey &&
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
      ...(readForgeHosting(account).ownNode ? { feedOnly: true } : {}),
      ...(rotate ? { rotate, isCurrent: () => ownsProgress() && stillSignedIn(accountsStore.getState().accounts[accountId]) } : {}),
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
