import { usePublishComment, type Account } from '@bitsocial/bitsocial-react-hooks';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/button';
import { ExportKey } from '../../components/export-key';
import { showAccountDialog } from '../../stores/use-account-dialog';
import { accountSettingsUrl, refreshAccountSettings, type AccountService } from '@bitsocial/account-client';
import { isSignedInAccount, readForgeHosting, setOwnNode } from '../../stores/use-forge-profile-store';

const field = 'mt-1 block w-full rounded-xl border border-input bg-background px-3 py-2 text-base text-foreground focus-visible:outline-blue-glow';

function ServiceSettings({ service, className }: { service: AccountService; className?: string }) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<'loading' | 'failed'>();
  const [refreshed, setRefreshed] = useState<string>();
  const href = accountSettingsUrl(service) ?? refreshed;
  async function discover() {
    setStatus('loading');
    try {
      const url = await refreshAccountSettings(service);
      if (url) setRefreshed(url);
      else setStatus('failed');
    } catch {
      setStatus('failed');
    }
  }
  if (href)
    return (
      <a href={href} className={className} rel='noopener noreferrer' target='_blank'>
        {t('auth.accountSecurity')} ↗
      </a>
    );
  return (
    <>
      <button type='button' className={className} disabled={status === 'loading'} onClick={discover}>
        {t('auth.accountSecurity')}
      </button>
      {status === 'failed' && <span role='alert'>{t('auth.requestFailed')}</span>}
    </>
  );
}

export function AccountTools({ account }: { account: Account }) {
  const { t } = useTranslation();
  const { ownNode, signedIn, localIdentity, deviceOnly } = readForgeHosting(account);
  const [status, setStatus] = useState<'saving' | 'failed' | 'saved'>();
  const busy = status === 'saving';
  async function saveNode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    setStatus('saving');
    try {
      await setOwnNode(account.id, ownNode ? undefined : { url: String(values.get('node') ?? '').trim(), authKey: String(values.get('nodeKey') ?? '').trim() });
      form.reset();
      setStatus('saved');
    } catch {
      setStatus('failed');
    }
  }
  return (
    <section className='glass-panel grid gap-4 px-6 py-5 text-sm'>
      <h2 className='font-display text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground'>{t('auth.identity')}</h2>
      <ExportKey accountId={account.id} />
      <div className='flex flex-wrap gap-2'>
        {signedIn && isSignedInAccount(account) && (
          <ServiceSettings
            key={JSON.stringify([signedIn.service.host, signedIn.service.api, signedIn.service.settings])}
            service={signedIn.service}
            className='self-center text-sm font-semibold underline'
          />
        )}
        {signedIn || (localIdentity && !deviceOnly) ? (
          <Button type='button' size='sm' variant='outline' onClick={() => showAccountDialog('credentials')}>
            {t(signedIn ? 'auth.changeLogin' : 'auth.restoreLogin')}
          </Button>
        ) : null}
        {signedIn ? (
          <Button type='button' size='sm' variant='outline' onClick={() => showAccountDialog('delete')}>
            {t('auth.delete')}
          </Button>
        ) : (
          <>
            <Button type='button' size='sm' variant='outline' onClick={() => showAccountDialog('login')}>
              {t('auth.login')}
            </Button>
            <Button type='button' size='sm' variant='outline' onClick={() => showAccountDialog('signup')}>
              {t('auth.signup')}
            </Button>
            <Button type='button' size='sm' variant='outline' onClick={() => showAccountDialog('import')}>
              {t('auth.useBackup')}
            </Button>
          </>
        )}
      </div>
      <details className='border-t border-border/50 pt-3'>
        <summary className='cursor-pointer break-all'>
          {t('auth.ownNode')} {ownNode?.url}
        </summary>
        <form onSubmit={saveNode} className='mt-3 grid gap-3'>
          <p className='text-muted-foreground'>{t('auth.nodeNote')}</p>
          {!ownNode && (
            <>
              <label htmlFor='node-url'>
                {t('auth.nodeUrl')}
                <input id='node-url' name='node' type='url' className={field} autoComplete='off' required readOnly={busy} />
              </label>
              <label htmlFor='node-auth'>
                {t('auth.nodeKey')}
                <input id='node-auth' name='nodeKey' type='password' className={field} autoComplete='off' required readOnly={busy} />
              </label>
            </>
          )}
          <Button type='submit' disabled={busy} variant='outline' size='sm' className='justify-self-start'>
            {t(ownNode ? 'auth.disconnect' : 'auth.connect')}
          </Button>
          {status === 'failed' && <p role='alert'>{t('auth.nodeError')}</p>}
          {status === 'saved' && <p role='status'>{t('auth.nodeSaved')}</p>}
        </form>
      </details>
    </section>
  );
}

export function OwnProfilePost({ address }: { address: string }) {
  const { t } = useTranslation();
  const [content, setContent] = useState('');
  const [status, setStatus] = useState<'sending' | 'failed' | 'sent'>();
  const busy = status === 'sending';
  const { publishComment, abandonPublish } = usePublishComment({
    communityAddress: address,
    content: content.trim(),
    onChallenge: async (_challenge, _comment, abandon) => {
      setStatus('failed');
      await abandon?.();
    },
    onChallengeVerification: async ({ challengeSuccess }) => {
      if (challengeSuccess) setContent('');
      setStatus(challengeSuccess ? 'sent' : 'failed');
    },
    onError: (_error, _comment, info) => {
      if (info?.final) setStatus('failed');
    },
  });
  async function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !content.trim()) return;
    setStatus('sending');
    try {
      await publishComment();
    } catch {
      setStatus('failed');
    }
  }
  return (
    <form className='mt-4 grid gap-2 text-sm' onSubmit={publish}>
      <label htmlFor='profile-note'>
        {t('profile.publishNote')}
        <textarea
          className={field}
          id='profile-note'
          value={content}
          rows={3}
          required
          readOnly={busy}
          onChange={(e) => {
            setContent(e.currentTarget.value);
            setStatus(undefined);
          }}
        />
      </label>
      {busy ? (
        <Button
          type='button'
          variant='outline'
          onClick={async () => {
            await abandonPublish();
            setStatus(undefined);
          }}
        >
          {t('profile.cancelPost')}
        </Button>
      ) : (
        <Button type='submit' disabled={!content.trim()} className='justify-self-start'>
          {t('profile.publish')}
        </Button>
      )}
      {status === 'failed' && <span role='alert'>{t('profile.publishFailed')}</span>}
      {status === 'sent' && <span role='status'>{t('profile.published')}</span>}
    </form>
  );
}
