import { pretty, publicationDate, type Dataset, type Row } from '../../lib/catalog';
import { joined, text } from './record-links';

export function OrganizationSummary({row, table}: {row: Row; table: Dataset}) {
  const active = row.status === 'active' && row.audience === 'publishable';
  return <>
    <h1>{text(row.canonical_name) || 'Organization'}</h1>
    <p className="profile-byline">{joined(row.org_kind === 'sam_registrant' ? 'Federal registrant' : pretty(text(row.org_kind)), row.state, row.country, row.status)}</p>
    <p>{joined(row.org_id, 'As of ' + text(row.as_of), 'SpicyEntities published ' + publicationDate(table.published))}</p>
    {!active ? <p role="status">This record is outside the active public directory. No activity has been assigned to it.</p> :
      <>
        <h2>Explore public records</h2>
        <p>SpicyEntities matches some hearing listings and committee filings by name. Check the source before
          attributing a record to this organization. A listing alone cannot confirm testimony.</p>
        <p>{row.uei ? 'Federal records use Unique Entity ID ' + text(row.uei) + '.' :
          'No Unique Entity ID is available for award lookups.'}{' '}
          {row.ein ? 'Form 990 lookups use employer identification number ' + text(row.ein) + '. Organizations can share a tax ID.' :
          'No current employer identification number is available for Form 990 lookups.'}{' '}
          {!!row.fec_committee_id && 'The election committee ID is ' + text(row.fec_committee_id) + '.'}</p>
        <p className="profile-muted">This release cannot link rulemaking comments, lobbying clients or registrants,
          or court parties by organization ID. Each source covers different years. A missing match does not rule out activity.</p>
      </>}
  </>;
}
