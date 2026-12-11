import { createPrivateKey, createPublicKey, verify, webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  decryptAccountKey,
  deriveAccountSecrets,
  encryptAccountKey,
  forgeAccountMessage,
  getForgeAccountErrorCode,
  logInOnForge,
  logOutOnForge,
  normalizeEmail,
  signUpOnForge,
} from '../forge-account';

vi.mock('@pkcprotocol/pkc-js', () => ({ default: vi.fn(), createAnchorIpnsRecord: vi.fn() }));

const HOST = 'wss://host.example';
const EMAIL = 'me@example.com';
const PASSWORD = 'correct horse';
const PRIVATE_KEY = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=';
const DEFAULT_AUTH = '69as5-nmtwuytOTD86oLYx1yXSUe98A-QJWcLbEtr-A';
const FAST_AUTH = 'IE4yaqXnDmxPjVT092ZwCWLyPe3QYPH7zmMW2GXuv7I';
// Independent Node crypto fixture for the exact Seedit v1 KDF and AES-GCM wire format.
const ENCRYPTED_KEY = {
  v: 1,
  kdf: 'pbkdf2-sha256',
  iterations: 1000,
  iv: 'AAECAwQFBgcICQoL',
  ciphertext: 'T15gw0BFtNKxAwwh-LGdpHQB3pU49NZSwax_dTGho1q5tyn_68ZkOStpR22UDwaC',
} as const;
const jsonResponse = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const loginOptions = { forgeRpcUrl: HOST, email: EMAIL, password: PASSWORD };

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Seedit-compatible account encryption', () => {
  it('matches the fixed domain-separated KDF and wrapped signer fixtures', async () => {
    const secrets = await deriveAccountSecrets(' Me@Example.com ', PASSWORD, 1000);
    expect(normalizeEmail(' Me@Example.com ')).toBe(EMAIL);
    expect(secrets.authSecret).toBe(FAST_AUTH);
    expect(secrets.wrapKey.extractable).toBe(false);
    await expect(decryptAccountKey(secrets.wrapKey, ENCRYPTED_KEY)).resolves.toBe(PRIVATE_KEY);
    expect((await deriveAccountSecrets(EMAIL, PASSWORD)).authSecret).toBe(DEFAULT_AUTH);
    expect((await deriveAccountSecrets('other@example.com', PASSWORD, 1000)).authSecret).not.toBe(FAST_AUTH);
    expect((await deriveAccountSecrets(EMAIL, 'different password', 1000)).authSecret).not.toBe(FAST_AUTH);
  });

  it('wraps only the 32-byte signer seed with a fresh IV and a non-exportable key', async () => {
    const { wrapKey } = await deriveAccountSecrets(EMAIL, PASSWORD, 1000);
    const first = await encryptAccountKey(wrapKey, PRIVATE_KEY, 1000);
    const second = await encryptAccountKey(wrapKey, PRIVATE_KEY, 1000);
    expect(first).toMatchObject({ v: 1, kdf: 'pbkdf2-sha256', iterations: 1000 });
    expect(first.iv).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(first.ciphertext).toMatch(/^[A-Za-z0-9_-]{64}$/);
    expect(first.iv).not.toBe(second.iv);
    expect(JSON.stringify(first)).not.toContain(PRIVATE_KEY);
    await expect(decryptAccountKey(wrapKey, first)).resolves.toBe(PRIVATE_KEY);
  });

  it.each([
    { ...ENCRYPTED_KEY, v: 2 },
    { ...ENCRYPTED_KEY, kdf: 'other' },
    { ...ENCRYPTED_KEY, iterations: 0 },
    { ...ENCRYPTED_KEY, iterations: 2_000_001 },
    { ...ENCRYPTED_KEY, iterations: Infinity },
    { ...ENCRYPTED_KEY, iterations: 1.5 },
    { ...ENCRYPTED_KEY, iv: 'invalid' },
    { ...ENCRYPTED_KEY, ciphertext: 'A'.repeat(65) },
    { ...ENCRYPTED_KEY, ciphertext: '!'.repeat(64) },
    { ...ENCRYPTED_KEY, extra: 'A'.repeat(4096) },
    null,
  ])('rejects malformed or unbounded encrypted keys before decryption', async (encrypted) => {
    const { wrapKey } = await deriveAccountSecrets(EMAIL, PASSWORD, 1000);
    const decrypt = vi.spyOn(crypto.subtle, 'decrypt');
    const error = await decryptAccountKey(wrapKey, encrypted).catch((failure: unknown) => failure);
    expect(getForgeAccountErrorCode(error)).toBe('invalid_encrypted_key');
    expect(decrypt).not.toHaveBeenCalled();
  });

  it('rejects an incorrect wrapping key with a safe local code', async () => {
    const { wrapKey } = await deriveAccountSecrets(EMAIL, 'different password', 1000);
    const error = await decryptAccountKey(wrapKey, ENCRYPTED_KEY).catch((failure: unknown) => failure);
    expect(getForgeAccountErrorCode(error)).toBe('unlock_failed');
    expect(String(error)).not.toContain('different password');
  });
});

describe('Forge email/password account transport', () => {
  it('signs up with Seedit-compatible secrets and a service-bound proof without sending the password or raw signer', async () => {
    const requests: { url: string; init: RequestInit; body?: Record<string, unknown> }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        requests.push({ url, init, body: init.body ? JSON.parse(String(init.body)) : undefined });
        return url.endsWith('/auth/key-challenge')
          ? jsonResponse(200, { challenge: 'kc.fixture.mac' })
          : jsonResponse(201, { authKey: 'fk_device', credentialId: 'cred-1' });
      }),
    );
    await expect(
      signUpOnForge({
        forgeRpcUrl: HOST,
        email: ' Me@Example.com ',
        password: PASSWORD,
        accountPrivateKey: PRIVATE_KEY,
        displayName: 'Me',
        turnstileToken: 'anti-spam-proof',
      }),
    ).resolves.toEqual({ authKey: 'fk_device', credentialId: 'cred-1' });
    expect(requests.map(({ url }) => url)).toEqual(['https://host.example/auth/key-challenge', 'https://host.example/auth/account/signup']);
    const body = requests[1].body!;
    expect(body).toMatchObject({ email: EMAIL, authSecret: DEFAULT_AUTH, displayName: 'Me', turnstileToken: 'anti-spam-proof', label: 'bitsocial-forum' });
    const proof = body.keyProof as { publicKey: string; signature: string; challenge: string };
    const privateKey = createPrivateKey({
      key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from(PRIVATE_KEY, 'base64')]),
      format: 'der',
      type: 'pkcs8',
    });
    const publicKey = createPublicKey(privateKey);
    expect(verify(null, Buffer.from(forgeAccountMessage('https://host.example', 'kc.fixture.mac')), publicKey, Buffer.from(proof.signature, 'base64'))).toBe(true);
    expect(proof.publicKey).toBe(Buffer.from(String(publicKey.export({ format: 'jwk' }).x), 'base64url').toString('base64'));
    const { wrapKey } = await deriveAccountSecrets(EMAIL, PASSWORD);
    await expect(decryptAccountKey(wrapKey, body.encryptedKey)).resolves.toBe(PRIVATE_KEY);
    expect(JSON.stringify(requests)).not.toContain(PASSWORD);
    expect(JSON.stringify(requests)).not.toContain(PRIVATE_KEY);
    for (const { init } of requests) expect(init).toMatchObject({ credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
  });

  it('logs in using the default auth secret and unlocks an older compatible envelope', async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse(200, { authKey: 'fk_device', credentialId: 'cred-2', encryptedKey: ENCRYPTED_KEY }));
    vi.stubGlobal('fetch', fetch);
    await expect(logInOnForge(loginOptions)).resolves.toEqual({ authKey: 'fk_device', credentialId: 'cred-2', privateKey: PRIVATE_KEY });
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0][0]).toBe('https://host.example/auth/account/login');
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ email: EMAIL, authSecret: DEFAULT_AUTH, label: 'bitsocial-forum' });
  });

  it.each(['invalid_login', 'email_taken', 'origin_not_allowed', 'account_disabled', 'rate_limited'])(
    'exposes the safe %s discriminator without retaining remote text',
    async (code) => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => jsonResponse(403, { code, error: `${PASSWORD} ${PRIVATE_KEY} fk_device` })),
      );
      const error = await logInOnForge(loginOptions).catch((failure: unknown) => failure);
      expect(getForgeAccountErrorCode(error)).toBe(code);
      expect(String(error)).not.toContain(PASSWORD);
      expect(String(error)).not.toContain(PRIVATE_KEY);
      expect(String(error)).not.toContain('fk_device');
    },
  );

  it('maps unknown remote codes and network messages to a generic local error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error(`${PASSWORD} fk_secret`);
      }),
    );
    const error = await logInOnForge(loginOptions).catch((failure: unknown) => failure);
    expect(getForgeAccountErrorCode(error)).toBe('request_failed');
    expect(String(error)).not.toContain(PASSWORD);
    expect(String(error)).not.toContain('fk_secret');
    expect(getForgeAccountErrorCode({ code: 'private-secret', message: 'remote' })).toBe('request_failed');
  });

  it('revokes a newly issued credential when the envelope is malformed before deriving its claimed iteration count', async () => {
    const fetch = vi.fn(async (url: string) =>
      url.endsWith('/auth/account/login')
        ? jsonResponse(200, { authKey: 'fk_device', encryptedKey: { ...ENCRYPTED_KEY, iterations: 1_000_000_000 } })
        : jsonResponse(200, { ok: true }),
    );
    vi.stubGlobal('fetch', fetch);
    const deriveBits = vi.spyOn(crypto.subtle, 'deriveBits');
    const error = await logInOnForge(loginOptions).catch((failure: unknown) => failure);
    expect(getForgeAccountErrorCode(error)).toBe('invalid_encrypted_key');
    // One PBKDF2 plus one HKDF authentication derivation; no host-selected PBKDF2 follows.
    expect(deriveBits).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenLastCalledWith('https://host.example/auth/account/logout', expect.objectContaining({ headers: { authorization: 'Bearer fk_device' } }));
  });

  it('best-effort revokes an unwrappable signer without hiding the original local failure', async () => {
    const fetch = vi.fn(async (url: string) =>
      url.endsWith('/auth/account/login')
        ? jsonResponse(200, { authKey: 'fk_device', encryptedKey: { ...ENCRYPTED_KEY, ciphertext: 'A' + ENCRYPTED_KEY.ciphertext.slice(1) } })
        : jsonResponse(503, { code: 'invalid_request', error: `${PASSWORD} fk_device` }),
    );
    vi.stubGlobal('fetch', fetch);
    const error = await logInOnForge(loginOptions).catch((failure: unknown) => failure);
    expect(getForgeAccountErrorCode(error)).toBe('unlock_failed');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(String(error)).not.toContain('fk_device');
  });

  it('logs out with only this device credential and checks the response', async () => {
    const fetch = vi.fn(async () => jsonResponse(200, { ok: true }));
    vi.stubGlobal('fetch', fetch);
    await logOutOnForge(HOST, 'fk_device');
    expect(fetch).toHaveBeenCalledWith(
      'https://host.example/auth/account/logout',
      expect.objectContaining({ method: 'POST', headers: { authorization: 'Bearer fk_device' }, credentials: 'omit', redirect: 'error' }),
    );
    fetch.mockResolvedValueOnce(jsonResponse(403, { code: 'unauthenticated', error: 'fk_device' }));
    const error = await logOutOnForge(HOST, 'fk_device').catch((failure: unknown) => failure);
    expect(getForgeAccountErrorCode(error)).toBe('unauthenticated');
    expect(String(error)).not.toContain('fk_device');
  });

  it('rejects an unsafe host before sending any account material', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await expect(logInOnForge({ ...loginOptions, forgeRpcUrl: 'ws://host.example' })).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });
});
