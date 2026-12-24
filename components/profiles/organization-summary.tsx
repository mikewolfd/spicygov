import { pretty, publicationDate, type Dataset, type Row } from '../../lib/catalog';
import {
  OPTIONAL_COLLECTIONS,
  ORGANIZATION_LOOKUP_DATE,
  buildOrganizationProfileHref,
  type OptionalCollectionKey,
  type SourceState,
} from '../../lib/organization-profiles';
import type { NavigateProfile } from '../../lib/profile-types';
import { ProfileLink, joined, text } from './record-links';

const STATE_LABEL: Record<SourceState, string> = {
  current: 'Current',
  historical: 'Historical',
  'verified-empty': 'Verified empty',
  unavailable: 'Unavailable',
};

export function OrganizationSummary({row, table, optionalStates, redirect, onNavigate}: {
  row: Row;
  table: Dataset;
  optionalStates?: Record<OptionalCollectionKey, SourceState>;
  redirect?: { currentId: string; since: string | null; reason: string | null } | null;
  onNavigate?: NavigateProfile;
}) {
  const status = text(row.status);
  const active = status === 'active' && row.audience === 'publishable';
  const successorHref = redirect?.currentId ? buildOrganizationProfileHref(redirect.currentId) : undefined;
  const asOf = text(row.as_of) || ORGANIZATION_LOOKUP_DATE;
  return <>
    <h1>{text(row.canonical_name) || 'Organization'}</h1>
    <p className="profile-byline">{joined(row.org_kind === 'sam_registrant' ? 'Federal registrant' : pretty(text(row.org_kind)), row.state, row.country, status)}</p>
    <p>{joined(row.org_id, 'As of ' + asOf, 'SpicyEntities published ' + publicationDate(table.published))}</p>
    {!active ? <div className="org-status-banner" role="status">
      <p>
        {status === 'merged' || status === 'duplicate'
          ? `This organization ID (${text(row.org_id)}) is retired (${status}). No new activity is assigned to this ID.`
          : status === 'split'
            ? `This organization ID (${text(row.org_id)}) was split into successor records. No activity is assigned to this ID.`
            : 'This record is outside the active public directory. No activity has been assigned to it.'}
      </p>
      {redirect && successorHref && <p>
        Successor profile:{' '}
        {onNavigate
          ? <ProfileLink href={successorHref} onNavigate={onNavigate}>{redirect.currentId}</ProfileLink>
          : <a href={successorHref}>{redirect.currentId}</a>}
        {redirect.since ? ` · since ${redirect.since}` : ''}
        {redirect.reason ? ` · ${redirect.reason}` : ''}
      </p>}
    </div> :
      <>
        <h2>Explore public records</h2>
        <p>SpicyEntities matches some hearing listings and committee filings by name. Check the source before
          attributing a record to this organization. A listing alone cannot confirm testimony.</p>
        <p>{row.uei ? 'Federal records use Unique Entity ID ' + text(row.uei) + '.' :
          'No Unique Entity ID is available for award lookups.'}{' '}
          {row.ein ? 'Form 990 lookups use employer identification number ' + text(row.ein) + '. Organizations can share a tax ID.' :
          'No current employer identification number is available for Form 990 lookups.'}{' '}
          {!!row.sec_cik && ('SEC issuer filings use CIK ' + text(row.sec_cik) + '. ') }
          {!!row.fec_committee_id && 'The election committee ID is ' + text(row.fec_committee_id) + '.'}</p>
        <p className="profile-muted">Each source covers different years. A missing match does not rule out activity outside the selected release.</p>
      </>}
    {optionalStates && <dl className="org-source-states" aria-label="Optional collection availability">
      {OPTIONAL_COLLECTIONS.map(({id, label}) => {
        const state = optionalStates[id];
        return <div key={id}>
          <dt>{label}</dt>
          <dd><span className={`source-state-badge source-state-${state}`}>{STATE_LABEL[state]}</span></dd>
        </div>;
      })}
    </dl>}
  </>;
}
