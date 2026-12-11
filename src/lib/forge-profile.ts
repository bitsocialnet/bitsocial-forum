import PKC, { createAnchorIpnsRecord } from '@pkcprotocol/pkc-js';

export type ForgeProfile = { forgeRpcUrl: string; address: string; createdAt: number };
export type ForgeProfileSigner = { address: string; privateKey: string };

type ForgePkc = Awaited<ReturnType<typeof PKC>>;
type ForgeCommunity = Awaited<ReturnType<ForgePkc['createCommunity']>>;
type HostedCommunity = Extract<ForgeCommunity, { publishAnchorRecord: unknown }>;
type HostProfileOptions = {
  forgeRpcUrl: string;
  signer: ForgeProfileSigner;
  authKey: string;
  displayName?: string;
};

const HOST_TIMEOUT_MS = 20_000;
const ANCHOR_TIMEOUT_MS = 45_000;
const CLEANUP_TIMEOUT_MS = 1_000;

const normalizeForgeRpcUrl = (value: string) => {
  const url = new URL(value.trim());
  const loopback = url.hostname === 'localhost' || url.hostname === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(url.hostname);
  if ((url.protocol !== 'wss:' && !(url.protocol === 'ws:' && loopback)) || url.username || url.password || url.search || url.hash || !/^\/*$/.test(url.pathname)) {
    throw new Error('The profile host must use a secure WebSocket URL without credentials or a path.');
  }
  return url.origin;
};

/** Invalid or absent configuration keeps the optional hosting control off. */
export const getForgeRpcUrl = (): string | undefined => {
  const configured = import.meta.env.VITE_FORGE_RPC_URL?.trim();
  if (!configured) return undefined;
  try {
    return normalizeForgeRpcUrl(configured);
  } catch {
    return undefined;
  }
};

const hostError = (error: unknown, secrets: string[] = []) => {
  const object = error && typeof error === 'object' ? error : {};
  const data = 'data' in object && object.data && typeof object.data === 'object' ? object.data : {};
  let message =
    'reason' in data && typeof data.reason === 'string'
      ? data.reason
      : 'message' in object && typeof object.message === 'string'
        ? object.message
        : 'The profile host request failed.';
  for (const secret of secrets) {
    if (secret) message = message.replaceAll(secret, '[redacted]');
  }
  return new Error(message);
};

const withTimeout = async <T>(operation: Promise<T>, timeoutMs = HOST_TIMEOUT_MS, controller?: AbortController): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const error = new Error('The profile host did not answer in time.');
          reject(error);
          controller?.abort(error);
        }, timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

// pkc-js accepts cancellation for hosted updates, but some list and creation waits ignore it.
const createForgeCommunity = (pkc: ForgePkc, options: Parameters<ForgePkc['createCommunity']>[0]) => {
  const controller = new AbortController();
  return withTimeout(pkc.createCommunity(options, { abortSignal: controller.signal }), HOST_TIMEOUT_MS, controller);
};

const base64ToBytes = (base64: string) => Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
const bytesToBase64 = (bytes: Uint8Array) => btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''));
const PKCS8_ED25519_PREFIX = [0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20];

export const signWithAccountKey = async (privateKey: string, message: string) => {
  const seed = base64ToBytes(privateKey);
  if (seed.length !== 32) throw new Error('The account key is not an Ed25519 key.');
  const key = await crypto.subtle.importKey('pkcs8', new Uint8Array([...PKCS8_ED25519_PREFIX, ...seed]), { name: 'Ed25519' }, true, ['sign']);
  const { x } = await crypto.subtle.exportKey('jwk', key);
  if (!x) throw new Error('Could not derive the account public key.');
  const publicKey = x.replace(/-/g, '+').replace(/_/g, '/');
  const signature = await crypto.subtle.sign('Ed25519', key, new TextEncoder().encode(message));
  return { publicKey: publicKey + '='.repeat((4 - (publicKey.length % 4)) % 4), signature: bytesToBase64(new Uint8Array(signature)) };
};

const readJsonObject = async (response: Response): Promise<Record<string, unknown>> => {
  const json: unknown = await response.json().catch(() => undefined);
  return json && typeof json === 'object' ? (json as Record<string, unknown>) : {};
};

export const postToForge = async (url: string, body?: unknown, headers: Record<string, string> = {}) => {
  const response = await fetch(url, {
    method: 'POST',
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(HOST_TIMEOUT_MS),
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    const { error, code } = await readJsonObject(response);
    throw Object.assign(new Error(typeof error === 'string' ? error : `The profile host answered ${response.status}.`), {
      code: typeof code === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(code) ? code : undefined,
    });
  }
  return readJsonObject(response);
};

/** The signed account proof is bound to this exact deployment origin. */
export const getForgeHttpOrigin = (forgeRpcUrl: string) => normalizeForgeRpcUrl(forgeRpcUrl).replace(/^ws/, 'http');

const profileCreateOptions = (ownerAddress: string, displayName?: string) => ({
  ...(displayName?.trim() ? { title: displayName.trim() } : {}),
  roles: { [ownerAddress]: { role: 'owner' } },
  suggested: { uiType: 'author' },
  settings: {
    fetchThumbnailUrls: false,
    challenges: [{ name: 'fail', options: { error: 'Only the owner can post to this profile.' }, publicOptions: ['error'], exclude: [{ roles: ['owner'] }] }],
    pages: { posts: [{ name: 'new', preloaded: true }], replies: [] },
  },
});

const isHosted = (community: ForgeCommunity): community is HostedCommunity => 'publishAnchorRecord' in community;

const assertProfile = (community: ForgeCommunity, ownerAddress: string): HostedCommunity => {
  if (
    !isHosted(community) ||
    community.address !== ownerAddress ||
    community.anchor?.publicKey !== ownerAddress ||
    community.roles?.[ownerAddress]?.role !== 'owner' ||
    Object.entries(community.roles ?? {}).some(([address, role]) => address !== ownerAddress && role.role === 'owner') ||
    community.suggested?.uiType !== 'author' ||
    !community.signer?.address
  ) {
    throw new Error('The profile host did not return a profile owned by this account.');
  }
  return community;
};

const destroyForgeClient = async (pkc?: ForgePkc) => {
  if (!pkc) return;
  try {
    // pkc-js unsubscribes serially. Let destruction finish in the background if the host stops answering.
    await withTimeout(pkc.destroy(), CLEANUP_TIMEOUT_MS);
  } catch {
    // Keep the original operation's result when cleanup times out or fails.
  }
};

const connectToForge = async (forgeRpcUrl: string, authKey: string) => {
  const pkc = await PKC({ pkcRpcClientsOptions: [`${forgeRpcUrl}/${authKey}`] });
  // RPC errors may contain the credential URL. Never log or expose their raw objects.
  pkc.on('error', () => {});
  try {
    const rpcClient = Object.values(pkc.clients.pkcRpcClients)[0];
    if (!rpcClient) throw new Error('No profile host client was created.');
    if (!rpcClient.settings) {
      await new Promise<void>((resolve, reject) => {
        const cleanup = () => {
          clearTimeout(timer);
          rpcClient.removeListener('settingschange', onSettings);
          pkc.removeListener('error', onError);
        };
        const onSettings = () => {
          cleanup();
          resolve();
        };
        const onError = (error: unknown) => {
          cleanup();
          reject(error);
        };
        const timer = setTimeout(() => onError(new Error('The profile host did not answer in time.')), HOST_TIMEOUT_MS);
        rpcClient.once('settingschange', onSettings);
        pkc.once('error', onError);
      });
    }
    return pkc;
  } catch (error) {
    await destroyForgeClient(pkc);
    throw error;
  }
};

/** Creates or resumes the signer-addressed profile without changing the account's browsing client. */
export const hostProfileOnForge = async ({ forgeRpcUrl, signer, authKey, displayName }: HostProfileOptions): Promise<ForgeProfile> => {
  let pkc: ForgePkc | undefined;
  const secrets = [signer.privateKey, authKey ?? ''];
  try {
    const url = normalizeForgeRpcUrl(forgeRpcUrl);
    if (!authKey || !/^[A-Za-z0-9_-]+$/.test(authKey)) throw new Error('Sign in to create your hosted profile.');
    pkc = await connectToForge(url, authKey);
    // .171 waits for the owner-scoped list here. An unlisted address only creates an inert remote instance.
    let candidate = await createForgeCommunity(pkc, { address: signer.address });
    let created = false;
    if (!isHosted(candidate)) {
      candidate = await createForgeCommunity(pkc, { ...profileCreateOptions(signer.address, displayName), anchor: { publicKey: signer.address } });
      created = true;
    }
    const community = assertProfile(candidate, signer.address);
    let sequence: string | number | undefined = created ? 0 : undefined;
    if (!created && community.anchorRecordSequence === undefined) {
      try {
        const prepared = await withTimeout(community.prepareAnchorPublish(), ANCHOR_TIMEOUT_MS);
        if (!prepared.hasPersistedAnchorRecord) sequence = prepared.nextSequence;
      } catch (error) {
        const object = error && typeof error === 'object' ? error : {};
        const data = 'data' in object && object.data && typeof object.data === 'object' ? object.data : {};
        const nodeError = 'nodeError' in data ? data.nodeError : undefined;
        const reason = 'reason' in data ? data.reason : undefined;
        if (nodeError === 'ERR_UNABLE_TO_DETERMINE_ANCHOR_SEQUENCE' || reason === 'No anchor record has been published for this community; sign sequence 0') sequence = 0;
        else throw error;
      }
    }
    if (sequence !== undefined) {
      const record = await createAnchorIpnsRecord({ anchorSigner: signer, minterIpnsName: community.signer.address, sequence });
      await withTimeout(community.publishAnchorRecord(record), ANCHOR_TIMEOUT_MS);
    }
    if (!community.started) await withTimeout(community.start(), ANCHOR_TIMEOUT_MS);
    return { forgeRpcUrl: url, address: signer.address, createdAt: Date.now() };
  } catch (error) {
    throw hostError(error, secrets);
  } finally {
    // Destroying the isolated RPC client detaches subscriptions; it does not stop the hosted profile.
    await destroyForgeClient(pkc);
  }
};

/** Finds only an existing, owner-scoped profile. Logging in never creates or starts one. */
export const lookupForgeProfile = async ({
  forgeRpcUrl,
  authKey,
  address,
}: {
  forgeRpcUrl: string;
  authKey: string;
  address: string;
}): Promise<{ profile: ForgeProfile; title?: string } | undefined> => {
  let pkc: ForgePkc | undefined;
  try {
    const url = normalizeForgeRpcUrl(forgeRpcUrl);
    if (!authKey || !/^[A-Za-z0-9_-]+$/.test(authKey)) throw new Error('Sign in to look up your hosted profile.');
    pkc = await connectToForge(url, authKey);
    const candidate = await createForgeCommunity(pkc, { address });
    if (!isHosted(candidate)) return undefined;
    const community = assertProfile(candidate, address);
    if (!community.started) return undefined;
    if (community.anchorRecordSequence === undefined) {
      try {
        const prepared = await withTimeout(community.prepareAnchorPublish(), ANCHOR_TIMEOUT_MS);
        if (!prepared.hasPersistedAnchorRecord) return undefined;
      } catch (error) {
        const object = error && typeof error === 'object' ? error : {};
        const data = 'data' in object && object.data && typeof object.data === 'object' ? object.data : {};
        if (
          ('nodeError' in data && data.nodeError === 'ERR_UNABLE_TO_DETERMINE_ANCHOR_SEQUENCE') ||
          ('reason' in data && data.reason === 'No anchor record has been published for this community; sign sequence 0')
        )
          return undefined;
        throw error;
      }
    }
    const title = community.title?.trim();
    return {
      profile: { forgeRpcUrl: url, address, createdAt: community.createdAt ?? Date.now() },
      ...(title ? { title } : {}),
    };
  } catch (error) {
    throw hostError(error, [authKey]);
  } finally {
    await destroyForgeClient(pkc);
  }
};
