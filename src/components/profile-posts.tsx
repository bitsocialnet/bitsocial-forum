import { useCrosspost, useFeed, type Comment } from '@bitsocial/bitsocial-react-hooks';
import { getPkcAddressFromPublicKey } from '@bitsocial/bitsocial-react-hooks/dist/lib/pkc-address.js';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { getShortAddress } from '../lib/community-identifier';
import { formatFullDate } from '../lib/time';
import { Button } from './button';

// A direct post must bear the owner's signature. For a retained copy, check the embedded post itself.
const isAuthorPost = (entry: Comment, address: string) => {
  const signature = entry.crosspost ? entry.crosspost.comment?.signature : entry.signature;
  if (signature?.type !== 'ed25519' || typeof signature.publicKey !== 'string') return false;
  try {
    return getPkcAddressFromPublicKey(signature.publicKey) === address;
  } catch {
    return false;
  }
};

// Only the signed update from this origin can establish a deletion or removal.
function originLabel(original: ReturnType<typeof useCrosspost>, cid: string) {
  const update = original.raw?.commentUpdate;
  if (!original.isCommunityVerified || update?.cid !== cid) return 'profile.unconfirmed';
  if (update.edit?.deleted) return 'profile.deleted';
  if (update.removed) return 'profile.removed';
  return 'profile.origin';
}

function ProfileEntry({ entry }: { entry: Comment }) {
  const { t } = useTranslation();
  const { crosspost } = entry;
  const original = useCrosspost({ crosspost });
  const label = originLabel(original, crosspost.cid);
  const live = label === 'profile.origin';
  const source = live ? original : crosspost.comment;
  const title = source.title || source.link || t('topics.untitled');
  const community = original.communityAddress || source.communityAddress || source.communityPublicKey;
  return (
    <li className='break-words py-3 text-sm'>
      {live && community ? (
        <Link className='font-medium hover:text-blue-glow' to={`/c/${encodeURIComponent(community)}/t/${encodeURIComponent(original.postCid || crosspost.cid)}`}>
          {title}
        </Link>
      ) : (
        <span className='font-medium'>{title}</span>
      )}
      {source.content && <p className='mt-1 whitespace-pre-wrap'>{source.content}</p>}
      <p className='mt-1 text-xs text-muted-foreground'>
        {t(label, { community: community ? getShortAddress(community) : t('community.eyebrow') })}
        {typeof source.timestamp === 'number' && (
          <>
            {' '}
            · <time>{formatFullDate(source.timestamp)}</time>
          </>
        )}
      </p>
    </li>
  );
}

// A bare key might never publish a profile. Keep listening without promising a result.
function ProfileLookup() {
  const { t } = useTranslation();
  const [waiting, setWaiting] = useState(true);
  useEffect(() => {
    const timer = window.setTimeout(() => setWaiting(false), 15000);
    return () => window.clearTimeout(timer);
  }, []);
  return t(waiting ? 'topics.loading' : 'profile.historyPending');
}

/** Feed shared across clients. A profile node never supplies local drafts or pending posts. */
export default function ProfilePosts({ address }: { address: string }) {
  const { t } = useTranslation();
  const { feed, hasMore, loadMore, error, state } = useFeed({ communities: [{ publicKey: address }], sortType: 'new', postsPerPage: 25 });
  const seen = new Set<string>();
  const entries = feed
    .filter((entry: Comment) => {
      const cid = entry.crosspost ? entry.crosspost.cid : entry.cid;
      if (!cid || entry.removed || entry.deleted || entry.edit?.deleted || entry.purged || !isAuthorPost(entry, address) || seen.has(cid)) return false;
      seen.add(cid);
      return true;
    })
    .sort((a: Comment, b: Comment) => (b.crosspost?.comment.timestamp ?? b.timestamp) - (a.crosspost?.comment.timestamp ?? a.timestamp));
  return (
    <section className='glass-panel px-6 py-5' aria-labelledby='shared-posts'>
      <h2 id='shared-posts' className='font-display text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground'>
        {t('profile.sharedPosts')}
      </h2>
      {entries.length > 0 ? (
        <ul className='mt-2 divide-y divide-border/50'>
          {entries.map((entry: Comment) =>
            entry.crosspost ? (
              <ProfileEntry key={entry.crosspost.cid} entry={entry} />
            ) : (
              <li key={entry.cid} className='break-words py-3 text-sm'>
                {entry.title && <p className='font-medium'>{entry.title}</p>}
                {entry.link && <p>{entry.link}</p>}
                {entry.content && <p className='whitespace-pre-wrap'>{entry.content}</p>}
                {typeof entry.timestamp === 'number' && <time className='text-xs text-muted-foreground'>{formatFullDate(entry.timestamp)}</time>}
              </li>
            ),
          )}
        </ul>
      ) : (
        <p className='mt-3 text-sm text-muted-foreground'>
          {error || state === 'failed' ? t('profile.historyFailed') : hasMore && feed.length === 0 ? <ProfileLookup key={address} /> : t('profile.noSharedPosts')}
        </p>
      )}
      {hasMore && feed.length > 0 && (
        <Button variant='outline' onClick={() => void loadMore()}>
          {t('topics.loadMore')}
        </Button>
      )}
    </section>
  );
}
