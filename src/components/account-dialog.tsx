import { X } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import {
  AccountKeyMismatch,
  activeIdentity,
  changeCredentials,
  continueWithoutEmail,
  defaultServiceHost,
  getActiveHosting,
  getForgeAccountErrorCode,
  importBareKey,
  logIn,
  removeAccount,
  signUp,
} from '../stores/forge-account';
import { formatDay } from '../lib/time';
import { showAccountDialog, useAccountDialog, type AccountDialogMode } from '../stores/use-account-dialog';
import { Button } from './button';
import { ExportKey } from './export-key';

const field = 'mt-1.5 block h-11 w-full rounded-xl border border-input bg-background px-3 text-base text-foreground focus-visible:outline-blue-glow';

const errorKeys: Record<string, string> = {
  subscription_active: 'auth.subscriptionActive',
  registered_not_saved: 'auth.registeredNotSaved',
  invalid_login: 'auth.invalidLogin',
  email_taken: 'auth.emailTaken',
  key_taken: 'auth.keyHasAccount',
  invalid_email: 'auth.invalidEmail',
  invalid_password: 'auth.invalidPassword',
  invalid_key: 'auth.invalidKey',
  invalid_service: 'auth.invalidService',
  invalid_code: 'auth.invalidCode',
  email_unverified: 'auth.unverified',
  no_account: 'auth.noAccount',
  rate_limited: 'auth.rateLimited',
  origin_not_allowed: 'auth.unavailable',
  antispam_failed: 'auth.challengeFailed',
  unsupported_antispam: 'auth.unsupportedChallenge',
  account_disabled: 'auth.disabled',
  unlock_failed: 'auth.unlockFailed',
  invalid_encrypted_key: 'auth.unlockFailed',
  connection_restricted: 'auth.connectionRestricted',
  connection_check_unavailable: 'auth.connectionCheckUnavailable',
  address_limit: 'auth.addressLimitLater',
};

// The day an `address_limit` refusal says the connection has room again. account-client keeps `retryAt`, in Unix seconds,
// from 0.1.1 on. It is a UTC midnight, so the local calendar day after the word "after" is never too early.
const retryDay = (caught: unknown) => {
  const retryAt = caught && typeof caught === 'object' && 'retryAt' in caught ? caught.retryAt : undefined;
  return typeof retryAt === 'number' && !isNaN(new Date(retryAt * 1000).getTime()) ? formatDay(retryAt) : undefined;
};
const titles = { signup: 'auth.signupTitle', login: 'auth.loginTitle', import: 'auth.useBackup', credentials: 'auth.changeLogin', delete: 'auth.delete' };
const actions = { signup: 'auth.signup', login: 'auth.login', import: 'auth.import', credentials: 'auth.saveLogin', delete: 'auth.delete' };

function AccountForm({ mode }: { mode: AccountDialogMode }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const preparation = useRef<AbortController | null>(null);
  const [submission, setSubmission] = useState<{ status: 'checking' | 'pending' } | { status: 'failed'; message: string; date?: string }>();
  const [initialIdentity] = useState(activeIdentity);
  const [mfaAttempt, setMfaAttempt] = useState(0);
  const { signedIn, pending } = getActiveHosting();
  // Only the email and provider survive a reload. Re-enter the other fields when resuming.
  const [verification, setVerification] = useState<'resume' | 'sent' | undefined>(() => (pending?.kind === mode ? 'resume' : undefined));
  const verifying = verification !== undefined;
  const [mismatch, setMismatch] = useState<AccountKeyMismatch>();
  const locked = submission?.status === 'pending';
  const busy = locked || submission?.status === 'checking';
  const isSignup = mode === 'signup';
  const isLogin = mode === 'login';
  const credentials = mode === 'credentials';
  const preset = credentials ? signedIn?.service?.host : undefined;
  const [host, setHost] = useState(() => preset || (pending?.kind === mode ? pending.service.host : defaultServiceHost()));
  const [editingService, setEditingService] = useState(!host);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.showModal();
    dialog.querySelector<HTMLInputElement>('input:not([type=hidden])')?.focus();
    return () => {
      preparation.current?.abort();
      dialog.close();
    };
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if ((mode === 'delete' || credentials) && activeIdentity() !== initialIdentity) {
      showAccountDialog(null);
      return;
    }
    const values = new FormData(event.currentTarget);
    const email = String(values.get('email') ?? '');
    const password = String(values.get('password') ?? '');
    const hostName = String(values.get('hostName') ?? host).trim();
    if ((credentials || isLogin || isSignup) && !hostName) {
      setEditingService(true);
      setSubmission({ status: 'failed', message: 'auth.invalidService' });
      return;
    }
    const mfaCode = mfaAttempt ? String(values.get('mfaCode') ?? '').trim() : undefined;
    const code = verifying ? String(values.get('code') ?? '').trim() : undefined;
    const displayName = String(values.get('displayName') ?? '').trim();
    if (isSignup && !displayName) {
      setSubmission({ status: 'failed', message: 'auth.nameRequired' });
      return;
    }
    if (verifying && !code) {
      setSubmission({ status: 'failed', message: 'auth.invalidCode' });
      return;
    }
    const check = isSignup ? new AbortController() : null;
    preparation.current = check;
    setSubmission({ status: check ? 'checking' : 'pending' });
    try {
      if (check) {
        const { isActiveAccount } = await signUp(
          { email, password, displayName, hostName, code },
          {
            signal: check.signal,
            onRegistering: () => {
              preparation.current = null;
              setSubmission({ status: 'pending' });
            },
          },
        );
        if (isActiveAccount) navigate('/profile');
      } else if (isLogin) {
        await logIn({ email, password, hostName, mfaCode, acceptedKeyChange: mismatch });
      } else if (credentials) {
        await changeCredentials({ email, password, hostName, code, mfaCode });
      } else if (mode === 'import') {
        await importBareKey(String(values.get('backup') ?? '').trim());
        navigate('/profile');
      } else if (mode === 'delete' && values.has('confirm')) {
        await removeAccount(mfaCode);
      }
    } catch (caught) {
      if (check?.signal.aborted) return;
      preparation.current = null;
      const error = getForgeAccountErrorCode(caught);
      const roomDay = error === 'address_limit' ? retryDay(caught) : undefined;
      if (caught instanceof AccountKeyMismatch) {
        setSubmission(undefined);
        setMfaAttempt(0);
        setMismatch(caught);
      } else if (error === 'email_unverified' && (isSignup || credentials)) {
        setSubmission(undefined);
        setMfaAttempt(0);
        setVerification('sent');
        requestAnimationFrame(() => dialogRef.current?.querySelector<HTMLInputElement>('#account-code')?.focus());
      } else if ((isLogin || credentials || mode === 'delete') && !verifying && (error === 'mfa_required' || error === 'invalid_mfa')) {
        setMfaAttempt((attempt) => attempt + 1);
        setSubmission(error === 'invalid_mfa' ? { status: 'failed', message: 'auth.invalidMfa' } : undefined);
        requestAnimationFrame(() => dialogRef.current?.querySelector<HTMLInputElement>('#account-mfa')?.focus());
      } else if (roomDay) setSubmission({ status: 'failed', message: 'auth.addressLimit', date: roomDay });
      else
        setSubmission({
          status: 'failed',
          message: credentials && error === 'registered_not_saved' ? 'auth.changedNotSaved' : (errorKeys[error] ?? 'auth.requestFailed'),
        });
      return;
    }
    showAccountDialog(null);
  }

  async function skipEmail() {
    const input = dialogRef.current?.querySelector<HTMLInputElement>('#account-display-name');
    const displayName = input?.value.trim();
    if (!displayName) {
      setSubmission({ status: 'failed', message: 'auth.nameRequired' });
      input?.focus();
      return;
    }
    setSubmission({ status: 'pending' });
    try {
      await continueWithoutEmail(displayName);
      showAccountDialog(null);
    } catch {
      setSubmission({ status: 'failed', message: 'auth.localFailed' });
    }
  }

  function cancelPreparation() {
    if (busy && !preparation.current) return false;
    preparation.current?.abort();
    return true;
  }

  function switchMode(to: AccountDialogMode) {
    if (cancelPreparation()) showAccountDialog(to);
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
        if (locked) dialog.showModal();
        else showAccountDialog(null);
      }}
    >
      <div className='flex items-start justify-between gap-3'>
        <h2 id='account-dialog-title' className='font-display text-xl font-semibold'>
          {t(titles[mode])}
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
      <form onSubmit={submit} className='mt-4 grid min-w-0 gap-4 text-sm'>
        {mode === 'import' ? (
          <>
            <p className='text-muted-foreground'>{t('auth.importNote')}</p>
            <label htmlFor='account-backup'>
              {t('auth.backup')}
              <input className={field} id='account-backup' name='backup' type='password' autoComplete='off' required readOnly={busy} />
            </label>
          </>
        ) : mode === 'delete' ? (
          <>
            <p className='break-all'>
              {signedIn?.email} · {signedIn?.service?.host}
            </p>
            <p>{t('auth.deleteNote')}</p>
            <label>
              <input type='checkbox' required name='confirm' disabled={busy} /> {t('auth.confirmDelete')}
            </label>
          </>
        ) : (
          <>
            <label htmlFor='account-email'>
              {t('auth.email')}
              <input
                className={field}
                id='account-email'
                name='email'
                type='text'
                inputMode='email'
                autoComplete='username'
                autoCapitalize='none'
                autoCorrect='off'
                spellCheck={false}
                required
                defaultValue={pending?.kind === mode ? pending.email : credentials ? signedIn?.email : undefined}
                readOnly={busy || verifying || !!mismatch || mfaAttempt > 0}
              />
            </label>
            {isSignup && (
              <label htmlFor='account-display-name'>
                {t('auth.displayName')}
                <input
                  className={field}
                  id='account-display-name'
                  name='displayName'
                  autoComplete='nickname'
                  required
                  maxLength={30}
                  readOnly={busy || verification === 'sent'}
                />
              </label>
            )}
            <label htmlFor='account-password'>
              {t(credentials ? 'auth.newPassword' : 'auth.password')}
              <input
                className={field}
                id='account-password'
                name='password'
                type='password'
                autoComplete={isLogin ? 'current-password' : 'new-password'}
                minLength={8}
                required
                readOnly={busy || verification === 'sent' || !!mismatch || mfaAttempt > 0}
                aria-describedby={!isLogin ? 'account-password-note' : undefined}
              />
            </label>
            {!isLogin && (
              <p id='account-password-note' className='text-muted-foreground'>
                {t(isSignup ? 'auth.passwordNote' : 'auth.changeNote')}
              </p>
            )}
            {preset ? (
              <p className='break-all'>{preset}</p>
            ) : (
              <details className='min-w-0 text-muted-foreground' open={editingService} onToggle={(e) => setEditingService(e.currentTarget.open)}>
                <summary className='cursor-pointer break-all'>
                  {t('auth.service')} · {host}
                </summary>
                <label className='mt-2 block' htmlFor='account-host'>
                  {t('auth.hostName')}
                  <input
                    id='account-host'
                    name='hostName'
                    className={field}
                    value={host}
                    required
                    autoComplete='off'
                    autoCapitalize='none'
                    spellCheck={false}
                    readOnly={busy || verifying || !!mismatch || mfaAttempt > 0}
                    onChange={(e) => setHost(e.currentTarget.value)}
                  />
                </label>
              </details>
            )}
            {verifying && (
              <>
                <p role='status'>{t(isSignup ? 'auth.verifyNote' : 'auth.verifyChange')}</p>
                <label htmlFor='account-code'>
                  {t('auth.code')}
                  <input className={field} required id='account-code' name='code' autoComplete='one-time-code' autoCapitalize='none' spellCheck={false} readOnly={busy} />
                </label>
                <Button
                  type='button'
                  size='sm'
                  variant='outline'
                  disabled={busy}
                  onClick={() => {
                    setSubmission(undefined);
                    setVerification(undefined);
                  }}
                >
                  {t('auth.editResend')}
                </Button>
              </>
            )}
            {mismatch && (
              <>
                <p role='alert'>{t('auth.keyMismatch')}</p>
                <ExportKey accountId={mismatch.earlierAccountId} />
              </>
            )}
          </>
        )}
        {mfaAttempt > 0 && (
          <label htmlFor='account-mfa'>
            {t('auth.mfaCode')}
            <input
              key={mfaAttempt}
              className={field}
              required
              id='account-mfa'
              name='mfaCode'
              autoComplete='one-time-code'
              autoCapitalize='none'
              spellCheck={false}
              readOnly={busy}
            />
          </label>
        )}
        {submission?.status === 'failed' && <p role='alert'>{t(submission.message, { date: submission.date })}</p>}
        <Button type='submit' disabled={busy} variant={mode === 'delete' ? 'destructive' : 'default'}>
          {t(busy ? (isSignup ? 'auth.creating' : isLogin ? 'auth.loggingIn' : 'auth.saving') : verifying ? 'auth.verify' : mismatch ? 'auth.acceptKey' : actions[mode])}
        </Button>
      </form>
      {(isLogin || isSignup) && (
        <p className='mt-4 text-center text-sm text-muted-foreground'>
          {t(isSignup ? 'auth.haveAccount' : 'auth.needAccount')}{' '}
          <button
            type='button'
            className='font-semibold text-foreground hover:text-blue-glow'
            disabled={locked}
            onClick={() => switchMode(isSignup ? 'login' : 'signup')}
          >
            {t(isSignup ? 'auth.login' : 'auth.signup')}
          </button>
        </p>
      )}
      {isSignup && !verifying && (
        <div className='mt-3 text-center text-sm'>
          <button type='button' className='hover:text-blue-glow' disabled={busy} onClick={() => void skipEmail()}>
            {t('auth.skipEmail')}
          </button>
          <p className='mt-1 text-muted-foreground'>{t('auth.skipEmailNote')}</p>
        </div>
      )}
      {isLogin && (
        <button type='button' className='mt-3 block w-full text-center text-sm hover:text-blue-glow' disabled={locked} onClick={() => switchMode('import')}>
          {t('auth.useBackup')}
        </button>
      )}
    </dialog>
  );
}

export default function AccountDialog() {
  const mode = useAccountDialog((state) => state.mode);
  return mode ? <AccountForm key={mode} mode={mode} /> : null;
}
