import { getForgeHttpOrigin, postToForge, signWithAccountKey } from './forge-profile';

export type EncryptedAccountKey = { v: 1; kdf: 'pbkdf2-sha256'; iterations: number; iv: string; ciphertext: string };
export type ForgeSignIn = { authKey: string; credentialId?: string };

const ACCOUNT_ERROR_CODES = [
  'invalid_login',
  'email_taken',
  'key_has_account',
  'invalid_email',
  'invalid_request',
  'account_disabled',
  'antispam_failed',
  'no_app_key',
  'unauthenticated',
  'rate_limited',
  'origin_not_allowed',
  'method_not_allowed',
  'service_not_configured',
  'invalid_challenge',
  'invalid_signature',
  'invalid_encrypted_key',
  'unlock_failed',
  'request_failed',
] as const;
export type ForgeAccountErrorCode = (typeof ACCOUNT_ERROR_CODES)[number];

class ForgeAccountError extends Error {
  readonly code: ForgeAccountErrorCode;
  constructor(code: ForgeAccountErrorCode) {
    // UI selects localized copy by code. Remote error text can contain credentials and is never retained.
    super(`Account request failed (${code}).`);
    this.name = 'ForgeAccountError';
    this.code = code;
  }
}

const accountError = (error: unknown): ForgeAccountError => {
  if (error instanceof ForgeAccountError) return error;
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  return new ForgeAccountError(ACCOUNT_ERROR_CODES.includes(code as ForgeAccountErrorCode) ? (code as ForgeAccountErrorCode) : 'request_failed');
};

export const getForgeAccountErrorCode = (error: unknown): ForgeAccountErrorCode => accountError(error).code;
export const normalizeEmail = (email: string) => email.trim().toLowerCase();

const KDF_ITERATIONS = 600_000;
const MAX_KDF_ITERATIONS = 2_000_000;
const ENCRYPTED_KEY_MAX_BYTES = 4096;
const bytesToBase64 = (bytes: Uint8Array) => btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''));
const base64ToBytes = (base64: string) => Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
const bytesToBase64Url = (bytes: Uint8Array) => bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const base64UrlToBytes = (value: string) => base64ToBytes(value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4));

const validIterations = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_KDF_ITERATIONS;

/** Matches Seedit's v1 envelope while bounding host-controlled work and encoded key sizes. */
const readEncryptedAccountKey = (value: unknown): EncryptedAccountKey => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ForgeAccountError('invalid_encrypted_key');
  const envelope = value as Record<string, unknown>;
  if (
    envelope.v !== 1 ||
    envelope.kdf !== 'pbkdf2-sha256' ||
    !validIterations(envelope.iterations) ||
    typeof envelope.iv !== 'string' ||
    !/^[A-Za-z0-9_-]{16}$/.test(envelope.iv) ||
    typeof envelope.ciphertext !== 'string' ||
    !/^[A-Za-z0-9_-]{64}$/.test(envelope.ciphertext) ||
    new TextEncoder().encode(JSON.stringify(envelope)).byteLength > ENCRYPTED_KEY_MAX_BYTES
  )
    throw new ForgeAccountError('invalid_encrypted_key');
  return { v: 1, kdf: 'pbkdf2-sha256', iterations: envelope.iterations, iv: envelope.iv, ciphertext: envelope.ciphertext };
};

/** The auth and wrapping keys use Seedit's exact salts, labels, and PBKDF2 parameters. */
export const deriveAccountSecrets = async (email: string, password: string, iterations = KDF_ITERATIONS) => {
  if (!validIterations(iterations)) throw new ForgeAccountError('invalid_encrypted_key');
  const passwordKey = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const masterBits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: new TextEncoder().encode(`forge-account-v1:${normalizeEmail(email)}`),
      iterations,
    },
    passwordKey,
    256,
  );
  const master = await crypto.subtle.importKey('raw', masterBits, 'HKDF', false, ['deriveBits', 'deriveKey']);
  const hkdfParams = (info: string) => ({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: new TextEncoder().encode(info) });
  const [authBits, wrapKey] = await Promise.all([
    crypto.subtle.deriveBits(hkdfParams('forge-auth-v1'), master, 256),
    crypto.subtle.deriveKey(hkdfParams('forge-key-wrap-v1'), master, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']),
  ]);
  return { authSecret: bytesToBase64Url(new Uint8Array(authBits)), wrapKey, iterations };
};

export const encryptAccountKey = async (wrapKey: CryptoKey, privateKeyBase64: string, iterations = KDF_ITERATIONS): Promise<EncryptedAccountKey> => {
  if (!validIterations(iterations)) throw new ForgeAccountError('invalid_encrypted_key');
  let seed: Uint8Array<ArrayBuffer>;
  try {
    seed = base64ToBytes(privateKeyBase64);
  } catch {
    throw new ForgeAccountError('invalid_encrypted_key');
  }
  if (seed.length !== 32) throw new ForgeAccountError('invalid_encrypted_key');
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, wrapKey, seed);
  return { v: 1, kdf: 'pbkdf2-sha256', iterations, iv: bytesToBase64Url(iv), ciphertext: bytesToBase64Url(new Uint8Array(ciphertext)) };
};

export const decryptAccountKey = async (wrapKey: CryptoKey, value: unknown): Promise<string> => {
  const encrypted = readEncryptedAccountKey(value);
  let plaintext: ArrayBuffer;
  try {
    plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: base64UrlToBytes(encrypted.iv) }, wrapKey, base64UrlToBytes(encrypted.ciphertext));
  } catch {
    throw new ForgeAccountError('unlock_failed');
  }
  if (plaintext.byteLength !== 32) throw new ForgeAccountError('invalid_encrypted_key');
  return bytesToBase64(new Uint8Array(plaintext));
};

export const forgeAccountMessage = (service: string, challenge: string) => `forge-rpc-account-v1\nservice: ${service}\nchallenge: ${challenge}`;

const readSignIn = (body: Record<string, unknown>): ForgeSignIn => {
  if (typeof body.authKey !== 'string' || !/^[A-Za-z0-9_-]+$/.test(body.authKey)) throw new ForgeAccountError('request_failed');
  return { authKey: body.authKey, ...(typeof body.credentialId === 'string' ? { credentialId: body.credentialId } : {}) };
};

/** The password and wrapping key stay local; Forge receives an auth secret and an encrypted signer. */
export const signUpOnForge = async ({
  forgeRpcUrl,
  email,
  password,
  accountPrivateKey,
  displayName,
  turnstileToken,
}: {
  forgeRpcUrl: string;
  email: string;
  password: string;
  accountPrivateKey: string;
  displayName?: string;
  turnstileToken?: string;
}): Promise<ForgeSignIn> => {
  try {
    const origin = getForgeHttpOrigin(forgeRpcUrl);
    const [{ authSecret, wrapKey, iterations }, { challenge }] = await Promise.all([deriveAccountSecrets(email, password), postToForge(`${origin}/auth/key-challenge`)]);
    if (typeof challenge !== 'string' || !challenge || challenge.length > 512) throw new ForgeAccountError('invalid_challenge');
    const encryptedKey = await encryptAccountKey(wrapKey, accountPrivateKey, iterations);
    const keyProof = { ...(await signWithAccountKey(accountPrivateKey, forgeAccountMessage(origin, challenge))), challenge };
    return readSignIn(
      await postToForge(`${origin}/auth/account/signup`, {
        email: normalizeEmail(email),
        authSecret,
        encryptedKey,
        keyProof,
        label: 'bitsocial-forum',
        ...(displayName ? { displayName } : {}),
        ...(turnstileToken ? { turnstileToken } : {}),
      }),
    );
  } catch (error) {
    throw accountError(error);
  }
};

/** Unlocks the same signer on another device. Any credential issued with an unusable envelope is revoked. */
export const logInOnForge = async ({
  forgeRpcUrl,
  email,
  password,
}: {
  forgeRpcUrl: string;
  email: string;
  password: string;
}): Promise<ForgeSignIn & { privateKey: string }> => {
  let signIn: ForgeSignIn | undefined;
  try {
    const origin = getForgeHttpOrigin(forgeRpcUrl);
    const secrets = await deriveAccountSecrets(email, password);
    const body = await postToForge(`${origin}/auth/account/login`, { email: normalizeEmail(email), authSecret: secrets.authSecret, label: 'bitsocial-forum' });
    signIn = readSignIn(body);
    const encryptedKey = readEncryptedAccountKey(body.encryptedKey);
    const { wrapKey } = encryptedKey.iterations === secrets.iterations ? secrets : await deriveAccountSecrets(email, password, encryptedKey.iterations);
    return { ...signIn, privateKey: await decryptAccountKey(wrapKey, encryptedKey) };
  } catch (error) {
    if (signIn) await logOutOnForge(forgeRpcUrl, signIn.authKey).catch(() => {});
    throw accountError(error);
  }
};

/** Revokes only this device's credential; response errors are available as safe local codes. */
export const logOutOnForge = async (forgeRpcUrl: string, authKey: string): Promise<void> => {
  try {
    if (!authKey || !/^[A-Za-z0-9_-]+$/.test(authKey)) throw new ForgeAccountError('unauthenticated');
    await postToForge(`${getForgeHttpOrigin(forgeRpcUrl)}/auth/account/logout`, undefined, { authorization: `Bearer ${authKey}` });
  } catch (error) {
    throw accountError(error);
  }
};
