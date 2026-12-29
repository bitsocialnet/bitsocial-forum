import { useAccount, useAccountComments, type Comment } from '@bitsocial/bitsocial-react-hooks';
import { Server } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { AccountTools, OwnProfilePost } from './account-tools';
import Avatar from '../../components/avatar';
import ProfilePosts from '../../components/profile-posts';
import Banner from '../../components/banner';
import { Button } from '../../components/button';
import { HOME_BANNER } from '../../lib/banners';
import { getShortAddress } from '../../lib/community-identifier';
import { formatFullDate, formatShortAge } from '../../lib/time';
import { getForgeSessionKey, isSignedInAccount, logOut, useGuestLogoutRecovery } from '../../stores/forge-account';
import { showAccountDialog } from '../../stores/use-account-dialog';
import { createForgeProfile, getHostedProfile, getProfileHost, readForgeHosting, useForgeProfileStore } from '../../stores/use-forge-profile-store';

type LogoutAttempt = { sessionKey: string; status: 'busy' | 'failed' };

const panelHeadingClassName = 'font-display text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground';

// Where an account comment opens: its topic, or the topic it replies to. Unpublished comments have no link yet.
function getCommentPath(comment: Comment): string | undefined {
  if (!comment.cid || !comment.communityAddress) return undefined;
  return `/c/${comment.communityAddress}/t/${comment.postCid ?? comment.cid}`;
}

export default function Profile() {
  const { t } = useTranslation();
  const [logout, setLogout] = useState<LogoutAttempt>();

  const account = useAccount();
  const { pending, retrying } = useGuestLogoutRecovery();
  const guestRecovery = pending && pending.guestId === account?.id ? pending : undefined;
  const { accountComments } = useAccountComments();
  const address: string | undefined = account?.author?.address;
  const displayName: string | undefined = account?.author?.displayName;
  const profile = getHostedProfile(account);
  const host = getProfileHost(account);
  const { localIdentity, ownNode, signedIn } = readForgeHosting(account);
  const session = isSignedInAccount(account) ? signedIn : undefined;
  const profileAddress = profile?.address ?? (session || localIdentity ? account?.signer?.address : undefined);
  const moving = profile && host && profile.forgeRpcUrl !== host;
  const sessionKey = session && getForgeSessionKey(account.id, session);
  const progress = useForgeProfileStore((state) => state.byAccount[account?.id]);
  const comments = [...(accountComments ?? [])].reverse();
  const now = Date.now();

  // Switching to a guest is part of logout. Only a newly authenticated session supersedes the attempt.
  if (sessionKey && logout && logout.sessionKey !== sessionKey) setLogout(undefined);

  async function signOut(target: string, retry?: () => Promise<void>) {
    const attempt: LogoutAttempt = { sessionKey: target, status: 'busy' };
    setLogout(attempt);
    try {
      await (retry ?? logOut)();
      setLogout((current) => (current === attempt ? undefined : current));
    } catch {
      const storedRecovery = useGuestLogoutRecovery.getState().pending?.sessionKey === target;
      const failure: LogoutAttempt | undefined = storedRecovery ? undefined : { ...attempt, status: 'failed' };
      setLogout((current) => (current === attempt ? failure : current));
    }
  }

  const logoutError = (logout?.status === 'failed' || (guestRecovery && !retrying)) && <span role='alert'>{t('auth.logoutFailed')}</span>;
  const retryLogout = guestRecovery && (
    <Button type='button' variant='outline' disabled={retrying} onClick={() => void signOut(guestRecovery.sessionKey, guestRecovery.retry)}>
      {t('auth.retryLogout')}
    </Button>
  );

  if (host && !sessionKey && !localIdentity && !ownNode) {
    return (
      <section className='glass-panel max-w-xl px-6 py-6'>
        <h1 className='font-display text-2xl font-semibold'>{t('auth.guestTitle')}</h1>
        <p className='mt-2 text-sm text-muted-foreground'>{t('auth.guestDescription')}</p>
        {logoutError}
        <div className='mt-5 flex flex-wrap gap-3'>
          {retryLogout}
          <Button onClick={() => showAccountDialog('login')}>{t('auth.login')}</Button>
          <Button variant='outline' onClick={() => showAccountDialog('signup')}>
            {t('auth.signup')}
          </Button>
          <Button variant='outline' onClick={() => showAccountDialog('import')}>
            {t('auth.useBackup')}
          </Button>
        </div>
      </section>
    );
  }

  return (
    <div className='flex max-w-3xl flex-col gap-6'>
      <section className='glass-panel overflow-hidden'>
        <Banner sources={HOME_BANNER} className='h-24 sm:h-28' />
        <div className='flex flex-col gap-4 px-6 pb-6 sm:flex-row sm:items-start'>
          <div className='relative -mt-10 w-fit rounded-full ring-4 ring-background'>
            <Avatar name={displayName} seed={address} size={80} />
          </div>
          <div className='min-w-0 flex-1 sm:pt-3'>
            <h1 className='break-words font-display text-3xl font-semibold text-headline'>{displayName || t('profile.anonymous')}</h1>
            {address ? <p className='mt-1 break-all text-sm text-muted-foreground'>{address}</p> : null}
          </div>
          {!profile && <p className='text-sm text-muted-foreground sm:pt-4'>{t('profile.postCount', { count: comments.length })}</p>}
        </div>
        {session && sessionKey && (
          <div className='flex flex-wrap items-center gap-3 border-t border-border/50 px-6 py-3 text-sm'>
            <span className='min-w-0 break-all text-muted-foreground'>
              {session.email} · {session.service.host}
            </span>
            <Button type='button' variant='outline' size='sm' disabled={logout?.status === 'busy'} onClick={() => void signOut(sessionKey)}>
              {t('auth.logout')}
            </Button>
            {logoutError}
          </div>
        )}
        {/* Logging out can also lead back to an identity without email, which is no guest. */}
        {!session && guestRecovery && (
          <div className='flex flex-wrap items-center gap-3 border-t border-border/50 px-6 py-3 text-sm'>
            {retryLogout}
            {logoutError}
          </div>
        )}
      </section>

      <section className='glass-panel px-6 py-5' aria-labelledby='profile-node'>
        <div className='flex flex-wrap items-center justify-between gap-3'>
          <h2 id='profile-node' className={panelHeadingClassName}>
            {t('profile.nodeTitle')}
          </h2>
          <span className='rounded-full border border-border px-2.5 text-xs leading-6 text-muted-foreground' role='status'>
            {profile ? t('profile.nodeCreated') : progress === 'creating' ? t('profile.nodeCreating') : t('profile.nodeStatus')}
          </span>
        </div>
        <p className='mt-3 max-w-2xl text-sm leading-relaxed text-muted-foreground'>{t('profile.nodeDescription')}</p>
        {profile && (
          <Link to={`/c/${profile.address}`} className='mt-3 inline-flex max-w-full items-center gap-2 text-sm text-muted-foreground hover:text-blue-glow'>
            <Server aria-hidden className='h-4 w-4 shrink-0' />
            <span className='break-all'>{profile.address}</span>
          </Link>
        )}
        {(!profile || moving) && (
          <div className='mt-5 flex flex-wrap items-center gap-3'>
            {moving && <p className='text-sm text-muted-foreground'>{t('profile.moveNote')}</p>}
            <Button disabled={!host || progress === 'creating'} onClick={() => void createForgeProfile(account.id, Boolean(moving))}>
              {t(moving ? 'profile.moveNode' : 'profile.createNode')}
            </Button>
            {ownNode && !profile && (
              <Button variant='outline' disabled={progress === 'creating'} onClick={() => void createForgeProfile(account.id, true)}>
                {t('profile.moveNode')}
              </Button>
            )}
            {progress === 'failed' ? (
              <span role='alert' className='text-sm text-muted-foreground'>
                {t('profile.nodeFailed')}
              </span>
            ) : !host && account?.id ? (
              <span className='text-sm text-muted-foreground'>{t('profile.nodeUnavailable')}</span>
            ) : null}
          </div>
        )}
        {ownNode && profile?.forgeRpcUrl === ownNode.url && <OwnProfilePost key={profile.address} address={profile.address} />}
      </section>
      {account?.id && <AccountTools key={account.id} account={account} />}

      {profileAddress && <ProfilePosts key={profileAddress} address={profileAddress} />}
      <section className='glass-panel px-6 py-5' aria-labelledby='profile-posts'>
        <h2 id='profile-posts' className={panelHeadingClassName}>
          {t(profile ? 'profile.devicePosts' : 'profile.postsTitle')}
        </h2>
        {comments.length === 0 ? (
          <p className='mt-3 text-sm text-muted-foreground'>{t(profile ? 'profile.noDevicePosts' : 'profile.noPosts')}</p>
        ) : (
          <ul className='mt-2 divide-y divide-border/50'>
            {comments.map((comment, index) => {
              const path = getCommentPath(comment);
              const label = comment.title || comment.content || t('topics.untitled');
              return (
                <li key={comment.cid ?? `pending-${index}`} className='flex items-baseline justify-between gap-4 py-3'>
                  <div className='min-w-0'>
                    {path ? (
                      <Link to={path} className='line-clamp-1 break-words text-sm font-medium text-foreground transition-colors hover:text-blue-glow'>
                        {label}
                      </Link>
                    ) : (
                      <span className='line-clamp-1 break-words text-sm text-muted-foreground'>{label}</span>
                    )}
                    <p className='mt-0.5 text-xs text-muted-foreground'>
                      {comment.parentCid ? t('profile.reply') : t('profile.topic')}
                      {comment.communityAddress ? ` · ${getShortAddress(comment.communityAddress)}` : null}
                      {path ? null : ` · ${t('profile.pending')}`}
                    </p>
                  </div>
                  {typeof comment.timestamp === 'number' ? (
                    <time className='shrink-0 text-xs text-muted-foreground' title={formatFullDate(comment.timestamp)}>
                      {formatShortAge(comment.timestamp, now)}
                    </time>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
