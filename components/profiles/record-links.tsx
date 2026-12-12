import type { ReactNode } from 'react';
import { display, pretty, type Collection, type Dataset, type Row } from '../../lib/catalog';
import { profileForJoin, profileForRow } from '../../lib/profile-keys';
import type { NavigateProfile } from '../../lib/profile-types';

export function ProfileLink({href, onNavigate, children}: {href: string; onNavigate: NavigateProfile; children: ReactNode}) {
  return <a href={href} onClick={event => {
    if (event.button || event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return;
    event.preventDefault();
    onNavigate(href);
  }}>{children}</a>;
}

export function relatedHref(collection: Collection, table: Dataset, row: Row, parent: string, field: string) {
  const link = collection.joins.find(j => j.child === table.id && j.parent === parent && j.child_columns.includes(field));
  const route = link && profileForJoin(collection, table.id, link, row);
  return route?.kind === 'profile' ? route.href : undefined;
}

export const text = (value: unknown) => value == null ? '' : display(value);
export const joined = (...items: unknown[]) => items.map(text).filter(Boolean).join(' · ');
export function chamber(type: unknown) {
  return type === 'sen' ? 'U.S. Senate' : type === 'rep' ? 'U.S. House' : text(type);
}

export function committeeRole(row: Row) {
  const position = text(row.position);
  const note = row.entry_label === 'after_departure' ? 'Listed after departure'
    : row.entry_label === 'corrected' ? 'Corrected directory entry'
    : row.entry_label === 'no_congress_gov_code' ? 'No Congress.gov code' : text(row.entry_label);
  const basis = row.position_basis === 'inferred' ? 'inferred from directory order' : text(row.position_basis);
  return joined(note, position && basis ? position + ' (' + basis + ')' : position);
}

export function registrationSummary(row: Row) {
  return joined(row.registration_status ? 'Reported status ' + row.registration_status : '',
    row.registration_date ? 'Registered ' + row.registration_date : '',
    row.registration_expiration_date ? 'Expiration ' + row.registration_expiration_date : '');
}

export function RecordLink({table, row, collection, onNavigate, origin, linkable = true}: {
  table: Dataset; row: Row; collection: Collection; onNavigate: NavigateProfile; origin?: string; linkable?: boolean;
}) {
  const local = profileForRow(table, row);
  let href = local.kind === 'profile' ? local.href : undefined;
  let title = '', subtitle = '';
  switch (table.id) {
    case 'member_terms':
      title = (text(row.term_start) || 'Start unknown') + ' – ' + (text(row.term_end) || 'End unknown');
      subtitle = joined(chamber(row.term_type), row.term_state, row.term_party, row.term_district != null ? 'District code ' + row.term_district : '');
      break;
    case 'congress_bills':
      title = text(row.title) || text(row.bill_id);
      subtitle = joined(row.bill_id, row.introduced_date);
      break;
    case 'bill_cosponsors': {
      const fromBill = origin === 'congress_bills';
      title = fromBill ? joined(row.full_name, row.bioguide_id) : text(row.bill_id);
      href = (fromBill ? relatedHref(collection, table, row, 'members', 'bioguide_id')
        : relatedHref(collection, table, row, 'congress_bills', 'bill_id')) ?? href;
      subtitle = joined(row.sponsorship_date, row.sponsorship_withdrawn_date ? 'Withdrawn ' + row.sponsorship_withdrawn_date : '');
      break;
    }
    case 'bill_actions': title = text(row.action_text); subtitle = text(row.action_date); break;
    case 'bill_sections': title = text(row.heading); subtitle = joined(row.section_number, row.version_code); break;
    case 'bill_versions': title = text(row.label); subtitle = joined(row.version_code, row.version_date); break;
    case 'amendments': title = text(row.purpose); subtitle = joined(row.amendment_id, row.submitted_date); break;
    case 'bill_committees':
      title = origin === 'committees' ? text(row.bill_id) : joined(row.name,row.system_code);
      subtitle = text(row.chamber);
      break;
    case 'committees':
      title = text(row.name) || text(row.system_code);
      subtitle = joined(row.system_code,row.chamber,row.committee_type);
      break;
    case 'committee_assignments':
      title = origin === 'committees'
        ? joined([row.name_first,row.name_last].filter(Boolean).join(' '),row.bioguide_id) : text(row.committee_name);
      subtitle = joined(origin === 'committees' ? row.committee_name : '',committeeRole(row),row.chamber,
        row.congress != null ? 'Congress ' + row.congress : '');
      break;
    case 'member_votes':
      title = origin === 'roll_call_votes' ? joined(row.member_name,row.bioguide_id || row.member_key,row.position)
        : joined(row.position,row.vote_id);
      subtitle = text(row.vote_date);
      break;
    case 'house_activity_reports': title = text(row.title); subtitle = text(row.date_issued); break;
    case 'fec_candidate_history': title = text(row.name); subtitle = joined(row.cycle, row.party, row.office_state); break;
    case 'sam_entities':
      title = joined(row.legal_business_name, row.entity_eft_indicator ? 'EFT indicator ' + row.entity_eft_indicator : 'No EFT indicator');
      subtitle = joined(row.state, registrationSummary(row));
      break;
  }
  if (!title) title = Object.entries(row)
    .filter(([k,v]) => v != null && typeof v !== 'object' && String(v).length <= 160 && !k.endsWith('_sha256'))
    .slice(0, 3).map(([k,v]) => pretty(k) + ' ' + display(v)).join(' · ') || table.label;
  return <li>
    {linkable && href ? <ProfileLink href={href} onNavigate={onNavigate}>{title}</ProfileLink> : title}
    {subtitle && <p>{subtitle}</p>}
    {linkable && local.kind === 'profile' && local.href !== href &&
      <ProfileLink href={local.href} onNavigate={onNavigate}>View cosponsorship</ProfileLink>}
  </li>;
}
