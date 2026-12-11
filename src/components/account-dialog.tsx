import { X } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { getForgeAccountErrorCode, logIn, signUp } from '../stores/forge-account';
import { showAccountDialog, useAccountDialog, type AccountDialogMode } from '../stores/use-account-dialog';
import { Button } from './button';

const field = 'mt-1.5 block h-11 w-full rounded-xl border border-input bg-background px-3 text-base text-foreground focus-visible:outline-blue-glow';

// Translate known conditions locally. Host replies and credential-bearing URLs stay out of the dialog.
const errorKeys: Record<string, string> = {
  registered_not_saved: 'auth.registeredNotSaved',
  invalid_login: 'auth.invalidLogin',
  email_taken: 'auth.emailTaken',
  key_has_account: 'auth.keyHasAccount',
  invalid_email: 'auth.invalidEmail',
  rate_limited: 'auth.rateLimited',
  origin_not_allowed: 'auth.unavailable',
  antispam_failed: 'auth.challengeFailed',
  account_disabled: 'auth.disabled',
  no_app_key: 'auth.noAppKey',
  unlock_failed: 'auth.unlockFailed',
  invalid_encrypted_key: 'auth.unlockFailed',
};

function AccountForm({ mode }: { mode: AccountDialogMode }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const preparation = useRef<AbortController | null>(null);
  const [submission, setSubmission] = useState<{ status: 'checking' | 'pending' } | { status: 'failed'; message: string }>();
  const locked = submission?.status === 'pending';
  const busy = locked || submission?.status === 'checking';
  const isSignup = mode === 'signup';

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.showModal();
    emailRef.current?.focus();
    return () => {
      preparation.current?.abort();
      dialog.close();
    };
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const values = new FormData(event.currentTarget);
    const email = String(values.get('email') ?? '');
    const password = String(values.get('password') ?? '');
    const displayName = String(values.get('displayName') ?? '').trim();
    if (isSignup && !displayName) {
      setSubmission({ status: 'failed', message: 'auth.nameRequired' });
      return;
    }
    const check = isSignup ? new AbortController() : null;
    preparation.current = check;
    setSubmission({ status: check ? 'checking' : 'pending' });
    try {
      if (check) {
        const { isActiveAccount } = await signUp(
          { email, password, displayName },
          {
            signal: check.signal,
            onRegistering: () => {
              preparation.current = null;
              setSubmission({ status: 'pending' });
            },
          },
        );
        if (isActiveAccount) navigate('/profile');
      } else {
        await logIn({ email, password });
      }
    } catch (caught) {
      if (check?.signal.aborted) return;
      preparation.current = null;
      setSubmission({ status: 'failed', message: errorKeys[getForgeAccountErrorCode(caught)] ?? 'auth.requestFailed' });
      return;
    }
    showAccountDialog(null);
  }

  function cancelPreparation() {
    if (busy && !preparation.current) return false;
    preparation.current?.abort();
    return true;
  }

  function switchMode() {
    if (!cancelPreparation()) return;
    setSubmission(undefined);
    showAccountDialog(isSignup ? 'login' : 'signup');
    emailRef.current?.focus();
  }

  return (
    <dialog
      ref={dialogRef}
      data-forge-account-dialog
      closedby={locked ? 'none' : 'closerequest'}
      aria-labelledby='account-dialog-title'
      className='sheet-glass m-auto max-h-[90dvh] w-[min(26rem,calc(100%-2rem))] overscroll-contain rounded-3xl border border-border bg-background p-6 text-foreground backdrop:overflow-hidden backdrop:overscroll-contain backdrop:bg-black/55'
      onCancel={(event) => {
        if (!cancelPreparation()) event.preventDefault();
      }}
      onClose={(event) => {
        const dialog = event.currentTarget;
        if (dialog.open || !dialog.isConnected) return;
        // Older browsers can force a close after repeated Escape presses.
        if (locked) dialog.showModal();
        else showAccountDialog(null);
      }}
    >
      <div className='flex items-start justify-between gap-3'>
        <h2 id='account-dialog-title' className='font-display text-xl font-semibold'>
          {t(isSignup ? 'auth.signupTitle' : 'auth.loginTitle')}
        </h2>
        <button
          type='button'
          aria-label={t('auth.close')}
          disabled={locked}
          onClick={() => {
            if (cancelPreparation()) dialogRef.current?.close();
          }}
          className='blue-hover rounded-full p-2 text-muted-foreground'
        >
          <X className='h-4 w-4' aria-hidden />
        </button>
      </div>
      <form onSubmit={submit} className='mt-4 grid gap-4'>
        <label className='text-sm' htmlFor='account-email'>
          {t('auth.email')}
          <input
            className={field}
            ref={emailRef}
            id='account-email'
            name='email'
            type='email'
            autoComplete='username'
            autoCapitalize='none'
            spellCheck={false}
            required
            maxLength={254}
            readOnly={busy}
          />
        </label>
        {isSignup && (
          <label className='text-sm' htmlFor='account-display-name'>
            {t('auth.displayName')}
            <input className={field} id='account-display-name' name='displayName' autoComplete='nickname' required maxLength={30} readOnly={busy} />
          </label>
        )}
        <label className='text-sm' htmlFor='account-password'>
          {t('auth.password')}
          <input
            className={field}
            key={mode}
            id='account-password'
            name='password'
            type='password'
            autoComplete={isSignup ? 'new-password' : 'current-password'}
            minLength={isSignup ? 8 : undefined}
            required
            readOnly={busy}
            aria-describedby={isSignup ? 'account-password-note' : undefined}
          />
        </label>
        {isSignup && (
          <p id='account-password-note' className='text-sm text-muted-foreground'>
            {t('auth.passwordNote')}
          </p>
        )}
        {submission?.status === 'failed' && (
          <p role='alert' className='text-sm text-foreground'>
            {t(submission.message)}
          </p>
        )}
        <Button type='submit' disabled={busy}>
          {t(busy ? (isSignup ? 'auth.creating' : 'auth.loggingIn') : isSignup ? 'auth.signup' : 'auth.login')}
        </Button>
      </form>
      <p className='mt-4 text-center text-sm text-muted-foreground'>
        {t(isSignup ? 'auth.haveAccount' : 'auth.needAccount')}{' '}
        <button type='button' className='font-semibold text-foreground hover:text-blue-glow' disabled={locked} onClick={switchMode}>
          {t(isSignup ? 'auth.login' : 'auth.signup')}
        </button>
      </p>
    </dialog>
  );
}

export default function AccountDialog() {
  const mode = useAccountDialog((state) => state.mode);
  return mode ? <AccountForm mode={mode} /> : null;
}
