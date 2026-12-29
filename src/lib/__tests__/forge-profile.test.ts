import { EventEmitter } from 'node:events';
import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getForgeRpcUrl, hostProfileOnForge, lookupForgeProfile } from '../forge-profile';

const { pkcMock, createAnchorMock } = vi.hoisted(() => ({
  pkcMock: vi.fn(),
  createAnchorMock: vi.fn(async (_options: { sequence: string | number | bigint }) => new Uint8Array([7, 7, 7])),
}));
vi.mock('@pkcprotocol/pkc-js', () => ({ default: pkcMock, createAnchorIpnsRecord: createAnchorMock }));

const HOST = 'wss://host.example';
const ADDRESS = '12D3KooWOwner';
const AUTH_KEY = 'fk_secret';
const signer = { address: ADDRESS, privateKey: 'account-secret' };

const hostedCommunity = () => ({
  address: ADDRESS,
  title: 'Profile owner',
  createdAt: 1234,
  anchor: { publicKey: ADDRESS },
  signer: { address: '12D3KooWMinter' },
  roles: { [ADDRESS]: { role: 'owner' } },
  suggested: { uiType: 'author' },
  anchorRecordSequence: undefined as string | undefined,
  started: false,
  prepareAnchorPublish: vi.fn(async () => ({ nextSequence: '9', currentAnchorRecordSequence: '4', hasPersistedAnchorRecord: true })),
  publishAnchorRecord: vi.fn(async (_record: Uint8Array) => ({})),
  start: vi.fn(async () => {}),
  delete: vi.fn(async () => {}),
});

const rpcClient = (community = hostedCommunity(), existing = false) => {
  const pkc = Object.assign(new EventEmitter(), {
    clients: { pkcRpcClients: { [HOST]: Object.assign(new EventEmitter(), { settings: {} as object | undefined }) } },
    createCommunity: vi
      .fn()
      .mockResolvedValueOnce(existing ? community : { address: ADDRESS })
      .mockResolvedValue(community),
    destroy: vi.fn(async () => {}),
  });
  pkcMock.mockResolvedValue(pkc);
  return pkc;
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('crypto', webcrypto);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('Forge profile transport', () => {
  it('creates an author profile at the account key, signs locally, and destroys only its isolated RPC client', async () => {
    const community = hostedCommunity();
    const pkc = rpcClient(community);
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const result = await hostProfileOnForge({ forgeRpcUrl: `${HOST}/`, signer, authKey: AUTH_KEY, displayName: ' Owner ' });

    expect(result).toMatchObject({ forgeRpcUrl: HOST, address: ADDRESS, createdAt: expect.any(Number) });
    expect(pkcMock).toHaveBeenCalledWith({ pkcRpcClientsOptions: [`${HOST}/${AUTH_KEY}`] });
    expect(pkc.createCommunity.mock.calls[0][0]).toEqual({ address: ADDRESS });
    expect(pkc.createCommunity.mock.calls[1][0]).toEqual({
      title: 'Owner',
      anchor: { publicKey: ADDRESS },
      roles: { [ADDRESS]: { role: 'owner' } },
      suggested: { uiType: 'author' },
      settings: {
        fetchThumbnailUrls: false,
        challenges: [{ name: 'fail', options: { error: 'Only the owner can post to this profile.' }, publicOptions: ['error'], exclude: [{ roles: ['owner'] }] }],
        pages: { posts: [{ name: 'new', preloaded: true }], replies: [] },
      },
    });
    expect(JSON.stringify(pkc.createCommunity.mock.calls)).not.toContain(signer.privateKey);
    expect(createAnchorMock).toHaveBeenCalledWith({ anchorSigner: signer, minterIpnsName: community.signer.address, sequence: 0 });
    expect(community.publishAnchorRecord).toHaveBeenCalledWith(new Uint8Array([7, 7, 7]));
    expect(community.start).toHaveBeenCalledOnce();
    expect(community.delete).not.toHaveBeenCalled();
    expect(pkc.destroy).toHaveBeenCalledOnce();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('gives profile creation a full deadline after a slow lookup', async () => {
    vi.useFakeTimers();
    const community = hostedCommunity();
    const pkc = rpcClient(community);
    pkc.createCommunity
      .mockReset()
      .mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => resolve({ address: ADDRESS }), 18_000)))
      .mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => resolve(community), 18_000)));
    const result = hostProfileOnForge({ forgeRpcUrl: HOST, signer, authKey: AUTH_KEY });
    await vi.advanceTimersByTimeAsync(36_000);
    await expect(result).resolves.toMatchObject({ address: ADDRESS });
    expect(pkc.createCommunity.mock.calls[1][1].abortSignal).not.toBe(pkc.createCommunity.mock.calls[0][1].abortSignal);
  });

  it.each(['lookup', 'create'])('releases a stalled %s even when the RPC client ignores cancellation', async (step) => {
    vi.useFakeTimers();
    const pkc = rpcClient();
    pkc.createCommunity.mockReset();
    if (step === 'create') pkc.createCommunity.mockResolvedValueOnce({ address: ADDRESS });
    pkc.createCommunity.mockReturnValueOnce(new Promise(() => {}));
    const failed = vi.fn();
    void hostProfileOnForge({ forgeRpcUrl: HOST, signer, authKey: AUTH_KEY }).catch(failed);
    await vi.advanceTimersByTimeAsync(20_000);
    const stalledCall = pkc.createCommunity.mock.lastCall;
    expect(stalledCall?.[1].abortSignal.aborted).toBe(true);
    expect(failed).toHaveBeenCalledWith(new Error('The profile host did not answer in time.'));
    expect(pkc.destroy).toHaveBeenCalledOnce();
  });

  it.each([undefined, '', 'invalid/key'])('requires an existing signed-in credential (%s) without issuing a key', async (authKey) => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await expect(hostProfileOnForge({ forgeRpcUrl: HOST, signer, authKey: authKey as string })).rejects.toThrow('Sign in');
    expect(pkcMock).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not issue a key when a signed-in credential fails', async () => {
    pkcMock.mockRejectedValueOnce(new Error('Credential revoked'));
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await expect(hostProfileOnForge({ forgeRpcUrl: HOST, signer, authKey: AUTH_KEY })).rejects.toThrow('Credential revoked');
    expect(pkcMock).toHaveBeenCalledOnce();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('reuses a remotely created profile after a failed start without creating or signing another anchor', async () => {
    const community = hostedCommunity();
    community.anchorRecordSequence = '0';
    community.start.mockRejectedValueOnce({ message: 'Permission denied', data: { reason: 'Start temporarily unavailable' } });
    const first = rpcClient(community, true);
    await expect(hostProfileOnForge({ forgeRpcUrl: HOST, signer, authKey: AUTH_KEY })).rejects.toThrow('Start temporarily unavailable');
    expect(first.destroy).toHaveBeenCalledOnce();
    expect(community.delete).not.toHaveBeenCalled();
    const second = rpcClient(community, true);
    await expect(hostProfileOnForge({ forgeRpcUrl: HOST, signer, authKey: AUTH_KEY })).resolves.toMatchObject({ address: ADDRESS });
    expect(second.createCommunity).toHaveBeenCalledOnce();
    expect(createAnchorMock).not.toHaveBeenCalled();
    expect(community.publishAnchorRecord).not.toHaveBeenCalled();
    expect(community.start).toHaveBeenCalledTimes(2);
  });

  it('keeps a published anchor retryable across sessions when starting the new profile failed', async () => {
    const community = hostedCommunity();
    community.publishAnchorRecord.mockImplementationOnce(async () => {
      community.anchorRecordSequence = '0';
      return {};
    });
    community.start.mockRejectedValueOnce(new Error('start unavailable'));
    rpcClient(community);
    await expect(hostProfileOnForge({ forgeRpcUrl: HOST, signer, authKey: AUTH_KEY })).rejects.toThrow('start unavailable');

    const newSession = { forgeRpcUrl: HOST, authKey: 'next_session' };
    rpcClient(community, true);
    await expect(lookupForgeProfile({ ...newSession, address: ADDRESS })).resolves.toBeUndefined();
    expect(community.start).toHaveBeenCalledTimes(1);

    rpcClient(community, true);
    await expect(hostProfileOnForge({ ...newSession, signer })).resolves.toMatchObject({ address: ADDRESS });
    expect(community.start).toHaveBeenCalledTimes(2);
    expect(community.publishAnchorRecord).toHaveBeenCalledOnce();
    expect(createAnchorMock).toHaveBeenCalledOnce();
  });

  it('recognizes an existing remote anchor even when the RPC snapshot omits its sequence', async () => {
    const community = hostedCommunity();
    const pkc = rpcClient(community, true);
    await hostProfileOnForge({ forgeRpcUrl: HOST, signer, authKey: AUTH_KEY });
    expect(community.prepareAnchorPublish).toHaveBeenCalledOnce();
    expect(community.publishAnchorRecord).not.toHaveBeenCalled();
    expect(createAnchorMock).not.toHaveBeenCalled();
    expect(pkc.createCommunity).toHaveBeenCalledOnce();
  });

  it('resumes a partial first publish without deleting the remote profile', async () => {
    const community = hostedCommunity();
    community.publishAnchorRecord.mockRejectedValueOnce(new Error('Publish temporarily unavailable'));
    rpcClient(community);
    await expect(hostProfileOnForge({ forgeRpcUrl: HOST, signer, authKey: AUTH_KEY })).rejects.toThrow('Publish temporarily unavailable');
    expect(community.delete).not.toHaveBeenCalled();
    community.prepareAnchorPublish.mockRejectedValueOnce({ code: -32004, data: { reason: 'No anchor record has been published for this community; sign sequence 0' } });
    rpcClient(community, true);
    await hostProfileOnForge({ forgeRpcUrl: HOST, signer, authKey: AUTH_KEY });
    expect(community.publishAnchorRecord).toHaveBeenCalledTimes(2);
    expect(community.start).toHaveBeenCalledOnce();
    expect(createAnchorMock.mock.calls.map(([options]) => options.sequence)).toEqual([0, 0]);
  });

  it('starts idempotently when the remote profile is already running', async () => {
    const community = hostedCommunity();
    community.anchorRecordSequence = '3';
    community.started = true;
    rpcClient(community, true);
    await hostProfileOnForge({ forgeRpcUrl: HOST, signer, authKey: AUTH_KEY });
    expect(community.start).not.toHaveBeenCalled();
    expect(community.publishAnchorRecord).not.toHaveBeenCalled();
  });

  it.each(['address', 'anchor', 'owner', 'author'] as const)('refuses an existing profile with mismatched %s', async (field) => {
    const community = hostedCommunity();
    if (field === 'address') community.address = '12D3KooWOther';
    if (field === 'anchor') community.anchor.publicKey = '12D3KooWOther';
    if (field === 'owner') community.roles[ADDRESS].role = 'moderator';
    if (field === 'author') community.suggested.uiType = 'forum';
    const pkc = rpcClient(community, true);
    await expect(hostProfileOnForge({ forgeRpcUrl: HOST, signer, authKey: AUTH_KEY })).rejects.toThrow('owned by this account');
    expect(community.publishAnchorRecord).not.toHaveBeenCalled();
    expect(community.start).not.toHaveBeenCalled();
    expect(pkc.destroy).toHaveBeenCalledOnce();
  });

  it('returns the redacted operation error even when RPC cleanup stalls', async () => {
    vi.useFakeTimers();
    const pkc = rpcClient();
    pkc.destroy.mockReturnValueOnce(new Promise<void>(() => {}));
    pkc.createCommunity.mockRejectedValueOnce({ data: { reason: `Rejected ${HOST}/${AUTH_KEY} ${signer.privateKey}` } });
    const failed = vi.fn();
    void hostProfileOnForge({ forgeRpcUrl: HOST, signer, authKey: AUTH_KEY }).catch(failed);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(failed).toHaveBeenCalledWith(new Error(`Rejected ${HOST}/[redacted] [redacted]`));
    expect(pkc.destroy).toHaveBeenCalledOnce();
  });

  it('cleans up the isolated client when the host does not become ready', async () => {
    vi.useFakeTimers();
    const pkc = rpcClient();
    pkc.clients.pkcRpcClients[HOST].settings = undefined;
    pkc.destroy.mockReturnValueOnce(new Promise<void>(() => {}));
    const failed = vi.fn();
    void hostProfileOnForge({ forgeRpcUrl: HOST, signer, authKey: AUTH_KEY }).catch(failed);
    await vi.advanceTimersByTimeAsync(21_000);
    expect(failed).toHaveBeenCalledWith(new Error('The profile host did not answer in time.'));
    expect(pkc.destroy).toHaveBeenCalledOnce();
    expect(pkc.listenerCount('error')).toBe(1);
    expect(pkc.clients.pkcRpcClients[HOST].listenerCount('settingschange')).toBe(0);
  });
});

describe('Forge host URL safety', () => {
  it.each([
    'ws://host.example',
    'https://host.example',
    'wss://key@host.example',
    'wss://host.example/key',
    'wss://host.example?key=secret',
    'wss://host.example#secret',
    'invalid',
  ])('disables invalid configuration and rejects %s before network access', async (url) => {
    vi.stubEnv('VITE_FORGE_RPC_URL', url);
    expect(getForgeRpcUrl()).toBeUndefined();
    await expect(hostProfileOnForge({ forgeRpcUrl: url, signer, authKey: AUTH_KEY })).rejects.toThrow();
    expect(pkcMock).not.toHaveBeenCalled();
  });

  it('uses Forge RPC unless the build turns accounts off', () => {
    vi.stubEnv('VITE_FORGE_RPC_URL', '');
    expect(getForgeRpcUrl()).toBe('wss://rpc.bitsocialforge.com');
    vi.stubEnv('VITE_FORGE_RPC_URL', 'off');
    expect(getForgeRpcUrl()).toBeUndefined();
  });

  it.each(['ws://127.0.0.1:9876', 'ws://[::1]:9876', 'ws://localhost:9876', HOST])('accepts %s', (url) => {
    vi.stubEnv('VITE_FORGE_RPC_URL', ` ${url}/ `);
    expect(getForgeRpcUrl()).toBe(url);
  });
});

describe('read-only Forge profile lookup', () => {
  it('restores only a remotely owned profile and its title', async () => {
    const community = hostedCommunity();
    community.started = true;
    community.anchorRecordSequence = '0';
    const pkc = rpcClient(community, true);
    await expect(lookupForgeProfile({ forgeRpcUrl: HOST, authKey: AUTH_KEY, address: ADDRESS })).resolves.toEqual({
      profile: { forgeRpcUrl: HOST, address: ADDRESS, createdAt: 1234 },
      title: 'Profile owner',
    });
    expect(pkc.createCommunity).toHaveBeenCalledOnce();
    expect(pkc.createCommunity.mock.calls[0][0]).toEqual({ address: ADDRESS });
    expect(community.start).not.toHaveBeenCalled();
    expect(community.publishAnchorRecord).not.toHaveBeenCalled();
    expect(createAnchorMock).not.toHaveBeenCalled();
    expect(pkc.destroy).toHaveBeenCalledOnce();
  });

  it('returns an absent profile even when RPC cleanup stalls', async () => {
    vi.useFakeTimers();
    const community = hostedCommunity();
    const pkc = rpcClient(community);
    pkc.destroy.mockReturnValueOnce(new Promise<void>(() => {}));
    const finished = vi.fn();
    void lookupForgeProfile({ forgeRpcUrl: HOST, authKey: AUTH_KEY, address: ADDRESS }).then(finished);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(finished).toHaveBeenCalledWith(undefined);
    expect(pkc.createCommunity).toHaveBeenCalledOnce();
    expect(community.start).not.toHaveBeenCalled();
    expect(community.publishAnchorRecord).not.toHaveBeenCalled();
    expect(pkc.destroy).toHaveBeenCalledOnce();
  });

  it('does not promote an unanchored pending claim into a hosted profile', async () => {
    const community = hostedCommunity();
    community.started = true;
    community.prepareAnchorPublish.mockRejectedValueOnce({ code: -32004, data: { reason: 'No anchor record has been published for this community; sign sequence 0' } });
    rpcClient(community, true);
    await expect(lookupForgeProfile({ forgeRpcUrl: HOST, authKey: AUTH_KEY, address: ADDRESS })).resolves.toBeUndefined();
    expect(community.start).not.toHaveBeenCalled();
    expect(community.publishAnchorRecord).not.toHaveBeenCalled();
  });
});

it('uses the live sequence for explicit minter rotation and fails closed on an unknown sequence', async () => {
  const community = hostedCommunity();
  rpcClient(community);
  await hostProfileOnForge({ forgeRpcUrl: HOST, signer, authKey: AUTH_KEY, rotate: true });
  expect(createAnchorMock).toHaveBeenCalledWith(expect.objectContaining({ sequence: '9' }));
  community.prepareAnchorPublish.mockRejectedValueOnce(new Error('unknown sequence'));
  rpcClient(community);
  await expect(hostProfileOnForge({ forgeRpcUrl: HOST, signer, authKey: AUTH_KEY, rotate: true })).rejects.toThrow('unknown sequence');
  expect(community.publishAnchorRecord).toHaveBeenCalledOnce();
});

it('stops an obsolete node move before publishing its anchor', async () => {
  const community = hostedCommunity();
  rpcClient(community);
  await expect(hostProfileOnForge({ forgeRpcUrl: HOST, signer, authKey: AUTH_KEY, rotate: true, isCurrent: () => false })).rejects.toThrow();
  expect(community.publishAnchorRecord).not.toHaveBeenCalled();
});
