import { useCommunities, type CommunityIdentifier } from '@bitsocial/bitsocial-react-hooks';
import { useTranslation } from 'react-i18next';

export default function FeedLoadingMessage({ communities, feedState }: { communities: CommunityIdentifier[]; feedState: string }) {
  const { t } = useTranslation();
  // useFeed owns the load. Observe its communities without starting another fetch or retry.
  const { communityLoadStatuses } = useCommunities({ communities, onlyIfCached: true });
  const count = communities.length;

  if (feedState === 'failed') return t('topics.unreachable', { count });
  if (count && communityLoadStatuses.every((status) => status.firstLoadFailed)) return t('topics.retrying', { count });
  return t('topics.loading');
}
