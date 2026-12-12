import type {Collection, Dataset, Join, Row} from './catalog';
import {supportingSection} from './catalog';
import {profileForJoin, profileForRow, profileRoute, profileScopes, type ProfileRoute} from './profile-keys';

type Destination = Extract<ProfileRoute, {href:string}>;

/** Resolve visible cells and complete drawer rows against the same catalog. */
export function profileLinks(collection: Collection, source: Dataset | undefined) {
  if (!source || supportingSection(source)) return;
  const ids = new Set<string>(), duplicate = new Set<string>();
  for (const {id} of collection.tables) {
    if (ids.has(id)) duplicate.add(id);
    ids.add(id);
  }
  if (duplicate.has(source.id) || !collection.tables.includes(source)) return;
  const table = source;
  const scopes = profileScopes(table).filter(name => table.columns.some(c => c.name === name && c.type === 'VARCHAR'));
  const outgoing = new Map<string, Join[]>();
  for (const join of collection.joins) {
    if (join.child !== table.id || join.direction === 'incoming') continue;
    for (const column of join.child_columns) outgoing.set(column, [...(outgoing.get(column) ?? []), join]);
  }

  function group(row: Row, field: string) {
    const value = row[field];
    if (!scopes.includes(field) || !Object.hasOwn(row, field) || typeof value !== 'string') return;
    const route = profileRoute(table, [{column:field, value}], 'collection');
    if (route.kind === 'collection') return route;
  }

  function record(row: Row) {
    const route = profileForRow(table, row);
    if (route.kind === 'profile') return route;
    // A registration can legitimately lack an EFT indicator.
    if (scopes.length === 1) return group(row, scopes[0]);
  }

  function reference(join: Join, row: Row) {
    if (duplicate.has(join.parent)) return;
    const route = profileForJoin(collection, table.id, join, row);
    if ('href' in route) return route;
  }

  function field(row: Row, column: string) {
    const scope = group(row, column);
    if (scope) return scope;
    const joins = outgoing.get(column);
    if (joins) {
      const exact = new Map<string, Destination>(), groups = new Map<string, Destination>();
      for (const join of joins) {
        const route = reference(join, row);
        if (route) (route.kind === 'profile' ? exact : groups).set(route.href, route);
      }
      // An ID within a composite key can reference its own subject. For a tie,
      // let the drawer show each named relationship and the native record.
      const targets = exact.size ? exact : groups;
      if (targets.size) return targets.size === 1 ? targets.values().next().value : undefined;
    }
    if (table.recordIdentity?.columns.includes(column)) {
      const route = profileForRow(table, row);
      if (route.kind === 'profile') return route;
    }
  }
  return {record, field, reference};
}
