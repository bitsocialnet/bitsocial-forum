import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { setAccount } from '@bitsocial/bitsocial-react-hooks';
import { signUpOnForge, logOutOnForge } from '../../lib/forge-account';
import { showAccountDialog } from '../../stores/use-account-dialog';
import AccountDialog from '../account-dialog';
import en from '../../../public/translations/en/default.json';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => en.auth[key.replace('auth.', '') as keyof typeof en.auth] }),
}));
vi.mock('@bitsocial/bitsocial-react-hooks', () => ({ setAccount: vi.fn() }));
vi.mock('@bitsocial/bitsocial-react-hooks/dist/stores/accounts/accounts-store.js', () => ({
  default: { getState: () => ({ activeAccountId: 'one', accounts: { one: { id: 'one', signer: { address: 'owner', privateKey: 'device-key' } } } }) },
}));
vi.mock('../../lib/forge-account', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/forge-account')>()),
  signUpOnForge: vi.fn(),
  logOutOnForge: vi.fn(),
}));

afterEach(() => vi.unstubAllEnvs());

it('tells the user to log in when registration succeeded and saving the session failed locally', async () => {
  vi.stubEnv('VITE_FORGE_RPC_URL', 'wss://host.example');
  vi.stubEnv('VITE_FORGE_RPC_TURNSTILE_SITEKEY', '');
  let acceptRegistration!: (session: { authKey: string }) => void;
  vi.mocked(signUpOnForge).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        acceptRegistration = resolve;
      }),
  );
  vi.mocked(setAccount).mockRejectedValue(new Error('private storage detail'));
  vi.mocked(logOutOnForge).mockResolvedValue();
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    showAccountDialog('signup');
    await act(async () =>
      root.render(
        <MemoryRouter>
          <AccountDialog />
        </MemoryRouter>,
      ),
    );
    const form = container.querySelector('form')!;
    form.querySelector<HTMLInputElement>('[name=email]')!.value = 'reader@example.test';
    form.querySelector<HTMLInputElement>('[name=password]')!.value = 'password-fixture';
    form.querySelector<HTMLInputElement>('[name=displayName]')!.value = 'Reader';
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(signUpOnForge).toHaveBeenCalledOnce();
    const dialog = container.querySelector('dialog')!;
    await act(async () => {
      dialog.close();
      dialog.dispatchEvent(new Event('close'));
    });
    expect(dialog.open).toBe(true);
    await act(async () => {
      acceptRegistration({ authKey: 'new-credential' });
    });
    expect(logOutOnForge).toHaveBeenCalledWith('wss://host.example', 'new-credential');
    expect(container.querySelector('[role=alert]')?.textContent).toMatch(/account was created.*log in/i);
    expect(container.textContent).not.toContain('private storage detail');
  } finally {
    await act(async () => root.unmount());
    container.remove();
    showAccountDialog(null);
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
  }
});
