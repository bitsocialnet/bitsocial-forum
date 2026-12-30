import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Link, MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setAccount, type Account } from '@bitsocial/bitsocial-react-hooks';
import {
  logInOnForge,
  changeForgeCredentials,
  deleteForgeAccount,
  verifyForgeAccount,
  signUpOnForge,
  logOutOnForge,
  discoverAccountService,
} from '../../lib/forge-account';
import { hostProfileOnForge, type ForgeProfile } from '../../lib/forge-profile';
import { showAccountDialog } from '../../stores/use-account-dialog';
import { useForgeProfileStore } from '../../stores/use-forge-profile-store';
import AccountDialog from '../account-dialog';
import en from '../../../public/translations/en/default.json';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const accounts = vi.hoisted(() => ({ activeAccountId: 'one', accounts: {} as Record<string, Account> }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: { date?: string }) => en.auth[key.replace('auth.', '') as keyof typeof en.auth].replace('{{date}}', values?.date ?? '{{date}}'),
  }),
}));
vi.mock('@bitsocial/bitsocial-react-hooks', () => ({ setAccount: vi.fn() }));
vi.mock('@bitsocial/bitsocial-react-hooks/dist/stores/accounts/accounts-store.js', () => ({
  default: { getState: () => accounts },
}));
vi.mock('../../lib/forge-account', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/forge-account')>()),
  logInOnForge: vi.fn(),
  changeForgeCredentials: vi.fn(),
  deleteForgeAccount: vi.fn(),
  signUpOnForge: vi.fn(),
  discoverAccountService: vi.fn(),
  verifyForgeAccount: vi.fn(),
  logOutOnForge: vi.fn(),
}));
vi.mock('../../lib/forge-profile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/forge-profile')>()),
  hostProfileOnForge: vi.fn(),
}));

function DialogFixture() {
  const { pathname } = useLocation();
  return (
    <>
      <output>{pathname}</output>
      <Link to='/other'>Other page</Link>
      <AccountDialog />
    </>
  );
}

let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  vi.resetAllMocks();
  vi.stubEnv('VITE_FORGE_RPC_URL', 'wss://host.example');
  vi.mocked(discoverAccountService).mockResolvedValue({ host: 'host.example', api: 'https://host.example/v1', node: 'wss://host.example' });
  accounts.activeAccountId = 'one';
  accounts.accounts = { one: { id: 'one', signer: { address: 'owner', privateKey: 'device-key' } } };
  useForgeProfileStore.setState({ byAccount: {} });
  vi.mocked(setAccount).mockImplementation(async (account) => {
    accounts.accounts[account.id] = account;
  });
  vi.mocked(logOutOnForge).mockResolvedValue();
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  showAccountDialog('signup');
  await act(async () =>
    root.render(
      <MemoryRouter>
        <DialogFixture />
      </MemoryRouter>,
    ),
  );
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  showAccountDialog(null);
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
  vi.unstubAllEnvs();
});

async function submitSignup() {
  const form = container.querySelector('form')!;
  form.querySelector<HTMLInputElement>('[name=email]')!.value = 'reader@example.test';
  form.querySelector<HTMLInputElement>('[name=password]')!.value = 'password-fixture';
  form.querySelector<HTMLInputElement>('[name=displayName]')!.value = 'Reader';
  await act(async () => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
}

it('tells the user to log in when registration succeeded and saving the session failed locally', async () => {
  const registration = Promise.withResolvers<{ authKey: string }>();
  vi.mocked(signUpOnForge).mockReturnValueOnce(registration.promise);
  vi.mocked(setAccount).mockRejectedValue(new Error('private storage detail'));
  await submitSignup();
  expect(signUpOnForge).toHaveBeenCalledOnce();
  const dialog = container.querySelector('dialog')!;
  await act(async () => {
    dialog.close();
    dialog.dispatchEvent(new Event('close'));
  });
  expect(dialog.open).toBe(true);
  await act(async () => registration.resolve({ authKey: 'new-credential' }));
  expect(logOutOnForge).toHaveBeenCalledWith(expect.objectContaining({ node: 'wss://host.example' }), 'new-credential');
  expect(container.querySelector('[role=alert]')?.textContent).toMatch(/account was created.*log in/i);
  expect(container.textContent).not.toContain('private storage detail');
});

it.each([true, false])('closes after registration while hosting is pending (registered account selected: %s)', async (selected) => {
  vi.mocked(signUpOnForge).mockImplementationOnce(async () => {
    if (!selected) {
      accounts.accounts.other = { id: 'other', signer: { address: 'other', privateKey: 'other-key' } };
      accounts.activeAccountId = 'other';
    }
    return { authKey: 'new-credential' };
  });
  const hosting = Promise.withResolvers<ForgeProfile>();
  vi.mocked(hostProfileOnForge).mockReturnValueOnce(hosting.promise);
  try {
    await submitSignup();
    expect(hostProfileOnForge).toHaveBeenCalledOnce();
    expect(useForgeProfileStore.getState().byAccount.one).toBe('creating');
    expect(container.querySelector('dialog')).toBeNull();
    expect(container.querySelector('output')?.textContent).toBe(selected ? '/profile' : '/');

    // The hosting response must not close a later dialog or replace the user's new route.
    await act(async () => {
      container.querySelector('a')!.click();
      showAccountDialog('login');
    });
    await act(async () => hosting.reject(new Error('profile temporarily unavailable')));
    expect(useForgeProfileStore.getState().byAccount.one).toBe('failed');
    expect(container.querySelector('output')?.textContent).toBe('/other');
    expect(container.querySelector('h2')?.textContent).toBe(en.auth.loginTitle);
  } finally {
    await act(async () => hosting.reject(new Error('test cleanup')));
  }
});

it('can finish email verification after closing and reopening signup without storing the password', async () => {
  vi.mocked(signUpOnForge).mockRejectedValueOnce({ code: 'email_unverified' });
  vi.mocked(verifyForgeAccount).mockResolvedValueOnce({ authKey: 'new-credential' });
  await submitSignup();
  await act(async () => showAccountDialog(null));
  await act(async () => showAccountDialog('signup'));
  const field = (name: string) => container.querySelector<HTMLInputElement>(`[name=${name}]`)!;
  expect(field('email').readOnly).toBe(true);
  expect(field('email').value).toBe('reader@example.test');
  expect(field('password').value).toBe('');
  expect(field('password').readOnly).toBe(false);
  expect(field('displayName').readOnly).toBe(false);
  field('displayName').value = 'Reader';
  field('password').value = 'password-fixture';
  field('code').value = 'abcdef12';
  await act(async () => field('code').form!.requestSubmit());
  expect(verifyForgeAccount).toHaveBeenCalledWith(expect.objectContaining({ code: 'abcdef12', email: 'reader@example.test', password: 'password-fixture' }));
  expect(signUpOnForge).toHaveBeenCalledTimes(1);
  expect(container.querySelector('dialog')).toBeNull();
});

it('uses a pending code and the original credentials to finish sign-up', async () => {
  vi.mocked(signUpOnForge).mockRejectedValueOnce(Object.assign(new Error('verification'), { code: 'email_unverified' }));
  vi.mocked(verifyForgeAccount).mockResolvedValueOnce({ authKey: 'new-credential' });
  await submitSignup();
  const input = container.querySelector<HTMLInputElement>('[name=code]')!;
  expect(input.autocomplete).toBe('one-time-code');
  expect(container.textContent).toContain(en.auth.verifyNote);
  input.value = 'abcdef12';
  await act(async () => {
    input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  expect(verifyForgeAccount).toHaveBeenCalledWith(expect.objectContaining({ code: 'abcdef12', email: 'reader@example.test', password: 'password-fixture' }));
  expect(container.querySelector('dialog')).toBeNull();
});

it.each(['login', 'credentials', 'delete'] as const)('prompts for MFA during %s and accepts a recovery code after a rejected authenticator code', async (mode) => {
  const service = { host: 'host.example', api: 'https://host.example/v1' };
  const account = accounts.accounts.one;
  account.pkc = { createSigner: vi.fn() } as unknown as Account['pkc'];
  if (mode !== 'login')
    account.forgeHosting = { signedIn: { service, forgeRpcUrl: service.api, email: 'reader@example.test', signedInAt: 1 }, authKeys: { [service.api]: 'saved' } };
  const action = mode === 'login' ? logInOnForge : mode === 'credentials' ? changeForgeCredentials : deleteForgeAccount;
  vi.mocked(action).mockRejectedValueOnce({ code: 'mfa_required' }).mockRejectedValueOnce({ code: 'invalid_mfa' }).mockRejectedValueOnce({ code: 'rate_limited' });
  await act(async () => showAccountDialog(mode));
  const form = container.querySelector('form')!;
  const input = (name: string) => form.querySelector<HTMLInputElement>('[name=' + name + ']')!;
  const submit = () =>
    act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
  if (mode === 'delete') input('confirm').checked = true;
  else {
    input('email').value = 'reader@example.test';
    input('password').value = 'password-fixture';
  }
  expect(input('mfaCode')).toBeNull();
  await submit();
  expect(input('mfaCode').autocomplete).toBe('one-time-code');
  input('mfaCode').value = '000123';
  await submit();
  expect(container.textContent).toContain(en.auth.invalidMfa);
  expect(input('mfaCode').value).toBe('');
  input('mfaCode').value = 'ABC-001234';
  await submit();
  if (mode === 'delete') expect(action).toHaveBeenLastCalledWith(service, 'device-key', 'ABC-001234');
  else expect(action).toHaveBeenLastCalledWith(expect.objectContaining({ mfaCode: 'ABC-001234' }));
  expect(JSON.stringify(account.forgeHosting ?? {})).not.toContain('ABC-001234');
});

it("says why the service refused a newcomer's connection, with the day it has room again", async () => {
  const retryAt = Date.UTC(2027, 0, 15, 12) / 1000;
  const day = new Date(retryAt * 1000).toLocaleDateString('en', { dateStyle: 'long' });
  await act(async () => showAccountDialog('signup'));
  for (const [refusal, text] of [
    [{ code: 'connection_restricted' }, en.auth.connectionRestricted],
    [{ code: 'connection_check_unavailable' }, en.auth.connectionCheckUnavailable],
    [{ code: 'address_limit', retryAt }, en.auth.addressLimit.replace('{{date}}', day)],
    [{ code: 'address_limit' }, en.auth.addressLimitLater],
  ] as const) {
    vi.mocked(signUpOnForge).mockRejectedValueOnce(refusal);
    await submitSignup();
    expect(container.querySelector('[role=alert]')?.textContent).toBe(text);
  }
  expect(en.auth.addressLimit).toContain('{{date}}');
});

it('continues without email once there is a display name', async () => {
  accounts.accounts.one!.forgeHosting = { browsingGuest: true };
  const skip = [...container.querySelectorAll('button')].find((button) => button.textContent === en.auth.skipEmail)!;
  await act(async () => skip.click());
  expect(container.querySelector('[role=alert]')?.textContent).toBe(en.auth.nameRequired);
  expect(setAccount).not.toHaveBeenCalled();

  container.querySelector<HTMLInputElement>('[name=displayName]')!.value = ' Reader ';
  await act(async () => skip.click());
  expect(accounts.accounts.one).toMatchObject({
    author: { displayName: 'Reader' },
    signer: { privateKey: 'device-key' },
    forgeHosting: { localIdentity: true, deviceOnly: true },
  });
  expect(accounts.accounts.one!.forgeHosting).not.toHaveProperty('browsingGuest');
  expect(discoverAccountService).not.toHaveBeenCalled();
  expect(container.querySelector('dialog')).toBeNull();
});
