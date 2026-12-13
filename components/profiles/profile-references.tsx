import {ReferencePreview} from './reference-preview';
import {connectionLabel, pretty, type Collection, type Dataset, type Filter, type Row} from '../../lib/catalog';
import {forwardLinks, readNavigationSource} from '../../lib/navigation';
import {profileRoute, profileScopes, type ProfileRoute} from '../../lib/profile-keys';
import {displayFilter} from '../../lib/profile-key-rules';
import {profileLinks} from '../../lib/profile-links';
import type {NavigateProfile} from '../../lib/profile-types';
import {opaqueIdentifier, ProfileLink, technicalKey, text} from './record-links';
import {billLabel, isBillId} from '../../lib/measure-label';

type Reference = {href: string; label: string; role: string; preview?: string};

export function measureReference({column,value}: Filter) {
  if (column === 'bill_id' && isBillId(value)) return billLabel(value);
  if (column !== 'vote_id') return;
  const roll = /^(\d+)-(house|senate)-(\d+)-(\d+)$/.exec(value);
  if (roll) return pretty(roll[2]) + ' roll call ' + roll[4] + ' · Congress ' + roll[1] + ' · Session ' + roll[3];
}

const roles: Record<string,string> = {
  sponsor_bioguide_id:'Sponsor', amended_bill_id:'Measure being amended',
  parent_system_code:'Parent committee', related_bill_id:'Related measure',
};

export function references(collection: Collection, table: Dataset, row: Row, current: string) {
  const links = profileLinks(collection,table);
  if (!links) return [];
  const results = new Map<string,Reference>();
  function add(route: ProfileRoute | undefined, label: string, role: string, name = '') {
    if (!route || !('href' in route) || route.href === current || results.has(route.href)) return;
    // The roll summary alone can link a verified, undisputed measure.
    if (table.id==='roll_call_votes' && route.id==='congress_bills') return;
    // The FEC workbook can assign the same ID and cycle to different people.
    if (table.id==='fec_election_results' && route.id==='fec_candidate_history') return;
    // Labels describe a qualified destination. They never participate in matching.
    const citation = route.filters.length === 1 && measureReference(route.filters[0]);
    const key = route.filters.filter(f => !technicalKey(f.column) && !opaqueIdentifier(f.value)).map(displayFilter).join(' · ');
    results.set(route.href, {href:route.href, label:name || citation || (key ? label + ' · ' + key : label), role,
      preview:route.kind==='profile' ? route.id : undefined});
  }
  for (const column of profileScopes(table)) {
    const value = row[column];
    if (typeof value === 'string') add(profileRoute(table,[{column,value}],'collection'),
      table.id === 'sam_entities' ? 'All registrations for this UEI' : 'All candidate cycles',pretty(column));
  }
  for (const join of collection.joins) {
    if (join.child !== table.id || join.direction === 'incoming') continue;
    const route = links.reference(join,row);
    if (!route) continue;
    if (table.id === 'congress_bills' && join.parent === 'members' &&
      join.child_columns.includes('sponsor_bioguide_id')) continue; // Already linked in the sponsor field.
    const target = collection.tables.find(t=>t.id===route.id);
    if (!target) continue;
    const column = join.child_columns.length === 1 ? join.child_columns[0] : '';
    const member = table.id === 'committee_assignments'
      ? [row.name_first,row.name_last].filter(Boolean).join(' ') : text(row.member_name);
    const name = column === 'bioguide_id' && target.id === 'members' ? member :
      column === 'system_code' && target.id === 'committees' ? text(row.committee_name) :
      column === 'parent_system_code' && target.id === 'committees' ? text(row.parent_name) : '';
    const label = connectionLabel(join,target.label);
    const descriptors = join.child_columns.filter((key,i) => key !== join.parent_columns[i] && !technicalKey(key))
      .map(key => pretty(key.replace(/_(?:id|code|key)$/, '')));
    const role = Object.hasOwn(roles,column) ? roles[column] : name ? label : descriptors.join(' · ');
    add(route,label,role,name);
  }
  for (const spec of collection.navigation ?? []) {
    // Candidate interpretations and publisher URLs retain their own context in View record.
    if (spec.source !== table.id || !spec.available || spec.candidates || spec.id === 'member_fec_ids') continue;
    const source = readNavigationSource(spec,row);
    for (const {target,filters} of forwardLinks(spec,row,source)) {
      if (!target.available || !target.directions?.forward.available || target.table.startsWith('@')) continue;
      const matches = collection.tables.filter(t => t.id === target.table);
      if (matches.length !== 1) continue;
      const [destination] = matches;
      const group = filters.length === 1 && profileScopes(destination).includes(filters[0].column);
      if (!group && target.completeKey !== true) continue;
      add(profileRoute(destination,filters,group ? 'collection' : 'profile'),destination.label,spec.meaning);
    }
  }
  return [...results.values()];
}

export function ProfileReferences({collection,table,row,current,onNavigate}:{
  collection:Collection;table:Dataset;row:Row;current:string;onNavigate:NavigateProfile;
}) {
  const items = references(collection,table,row,current);
  if (!items.length) return null;
  const render = ({href,label,role,preview}:Reference) => <li key={current + href}>
    <ProfileLink href={href} onNavigate={onNavigate}>{label}</ProfileLink>
    {role && role !== label && <p className="profile-muted">{role}</p>}
    {preview && <ReferencePreview collection={collection} id={preview} href={href} label={label}/>}
  </li>;
  return <section className="profile-refs" aria-label="Linked records">
    <h2>Linked records</h2>
    <ul>{items.slice(0,4).map(render)}</ul>
    {items.length > 4 && <details><summary>More linked records ({items.length-4})</summary>
      <ul>{items.slice(4).map(render)}</ul></details>}
  </section>;
}
