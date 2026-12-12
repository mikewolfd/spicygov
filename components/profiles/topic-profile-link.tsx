import type { Dataset, Row } from '../../lib/catalog';
import { profileForRow } from '../../lib/profile-keys';

// Topic releases can differ from the current Explorer publication. Check the
// entire declared key here and let the destination verify the actual record.
export function TopicProfileLink({table,row}: {table?:Dataset; row:Row}) {
  const route = table && profileForRow(table,row);
  return route?.kind === 'profile'
    ? <><a href={route.href}>Look up in SpicyGov</a>{' · '}</> : null;
}
