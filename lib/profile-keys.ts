import { childConditions, connectionFilters, supportingSection, uniqueTables, type Collection, type Dataset, type Filter, type Join, type Row } from './catalog';
import { organizations, organizationId } from './organization-profiles';
import { parseExact } from './exact-json';
import { filterKey, isStructuredColumnType, keyType, rowKey, validFilter, validateFilterValue } from './filter-values';
import { completeIdentity } from './record-lookup';
import {allowedKey, legacyCboTable} from './profile-key-rules';
import missingTargets from './profile-missing-targets.json' with { type: 'json' };
import grammar from './source-link-grammar.json' with { type: 'json' };

type Disposition = { kind: 'record' | 'supporting' | 'unavailable'; columns: string[]; reason: string };
type View = 'profile' | 'collection';
export type ProfileRoute =
  | { kind: View; id: string; filters: Filter[]; href: string }
  | { kind: 'choose' | 'unavailable'; reason: string };

// Bound pasted JSON and numeric conversions before they reach the reader.
const MAX_HREF = 16_384;
const MAX_VALUE = 2_048;
const unavailable = (reason: string): ProfileRoute => ({kind: 'unavailable', reason});

function readable(table: Dataset) {
  return table.recordsAvailable !== false &&
    ['current', 'older-publication', 'undocumented'].includes(table.metadataState);
}

// Approximate numbers can collapse distinct literals (e.g. 1e-400 and 0).
function exactKeyType(type: string) {
  return keyType(type) && !isStructuredColumnType(type) && type !== 'FLOAT' && type !== 'DOUBLE';
}

/** A declared key permits an exact lookup. Only a completed lookup proves uniqueness. */
export function profileDisposition(table: Dataset): Disposition {
  const columns = table.recordIdentity?.columns ?? [];
  const blocked = (reason: string): Disposition => ({kind: 'unavailable', columns, reason});
  if (!readable(table)) return blocked('Records or matching metadata are unavailable for this publication.');
  if (supportingSection(table)) return {kind: 'supporting', columns, reason: 'Inspect this table through its supporting section.'};
  if (!columns.length || table.recordIdentity?.basis !== 'declared_main_key') return blocked('No record key is declared.');
  if (new Set(columns).size !== columns.length) return blocked('The declared key repeats a column.');
  for (const name of columns) {
    const matches = table.columns.filter(c => c.name === name);
    if (!name.trim() || matches.length !== 1) return blocked('A key column is missing or ambiguous.');
    if (!exactKeyType(matches[0].type)) return blocked(`Exact lookup is unsupported for ${name} (${matches[0].type}).`);
  }
  return {kind: 'record', columns, reason: 'Check the complete key against the selected publication.'};
}

/** Reviewed groupings retain all cycles or registrations. Never infer scope from field spelling. */
export function profileScopes(table: Dataset): string[] {
  const {kind, columns} = profileDisposition(table);
  if (kind !== 'record' || columns.length !== 2) return [];
  if (table.id === 'fec_candidate_history' && columns.includes('candidate_id') && columns.includes('cycle')) return ['candidate_id'];
  if (table.id === 'sam_entities' && columns.includes('uei') && columns.includes('entity_eft_indicator')) return ['uei'];
  return [];
}

function literal(f: unknown): f is Filter {
  return validFilter(f) && Object.keys(f).length === (f.isNull ? 3 : 2) && f.values === undefined &&
    f.value.length <= MAX_VALUE;
}

/** Build both typed search results and links with the same canonical key order. */
export function profileRoute(table: Dataset, filters: Filter[], view: View = 'profile'): ProfileRoute {
  const disposition = profileDisposition(table);
  if (disposition.kind !== 'record') return unavailable(disposition.reason);
  if (!filters.every(literal)) return unavailable('Supply one exact value per key field.');
  const columns = view === 'profile' ? disposition.columns : profileScopes(table);
  if (view === 'profile' ? !completeIdentity(table, filters)
      : view !== 'collection' || filters.length !== 1 || !columns.includes(filters[0].column)) {
    return unavailable(columns.length ? `Required fields: ${columns.join(', ')}.` : 'This grouping is unavailable.');
  }
  const ordered = columns.map(column => {
    const {value,isNull} = filters.find(f => f.column === column)!;
    return {column,value,...(isNull ? {isNull} : {})};
  });
  if (table.id === organizations && (ordered.length !== 1 || ordered[0].column !== 'org_id' || !organizationId.test(ordered[0].value)))
    return unavailable('Enter a complete SpicyEntities organization ID.');
  if (!allowedKey(table.id, ordered)) return unavailable('This key has a missing or unsupported value.');
  for (const {column, value, isNull} of ordered) {
    if (isNull) continue;
    const type = table.columns.find(c => c.name === column)!.type;
    const check = validateFilterValue(value, type);
    if (!check.ok) return unavailable(check.reason);
  }
  const href = '/?' + new URLSearchParams({table: table.id, where: JSON.stringify(ordered), view});
  if (href.length > MAX_HREF) return unavailable('This key is too long for a profile link.');
  return {kind: view, id: table.id, filters: ordered, href};
}

function hasValues(table: Dataset, row: Row, columns: string[], allowNull = false) {
  return columns.every(name => {
    const type = table.columns.find(c => c.name === name)?.type;
    if (!type || !exactKeyType(type) || !Object.hasOwn(row, name)) return false;
    if (row[name] === null && allowNull) return true;
    const exact = rowKey(row[name], type);
    return exact !== undefined && String(row[name]).length <= MAX_VALUE && exact === filterKey(String(row[name]), type);
  });
}

export function profileForRow(table: Dataset, row: Row): ProfileRoute {
  const columns = table.recordIdentity?.columns ?? [];
  const filters = columns.map(column => row[column] === null
    ? {column, value:'', isNull:true as const} : {column, value:String(row[column])});
  if (!hasValues(table, row, columns, true) || !allowedKey(table.id, filters, row))
    return unavailable('The row lacks a complete, exact key.');
  return profileRoute(table, filters);
}

/** Accept an active join or its forward copy from related(), never an inferred relationship. */
export function profileForJoin(collection: Collection, sourceTableId: string, link: Join, row: Row): ProfileRoute {
  const tables = uniqueTables(collection.tables);
  const source = tables.get(sourceTableId);
  const target = tables.get(link.parent);
  // related() copies self-references, retaining both column arrays. Trust only the catalog's capabilities.
  const join = collection.joins.find(j => j.child === sourceTableId && j.parent === link.parent &&
    j.child_columns === link.child_columns && j.parent_columns === link.parent_columns);
  const group = !!target && join?.parent_columns.length === 1 && profileScopes(target).includes(join.parent_columns[0]);
  if (!source || !target || !readable(source) || !join || link.child !== sourceTableId ||
      link.direction === 'incoming' || join.direction === 'incoming' ||
      (join.directions && join.directions.forward?.available !== true) ||
      (!group && join.completeKey && join.completeKey.parent !== true) || !hasValues(source, row, join.child_columns)) {
    return unavailable('No complete forward reference is available.');
  }
  if (!childConditions(join, source)) return unavailable('The publication has invalid link conditions.');
  // A profile URL can express only exact key values. Never rewrite a source ID to guess a target.
  if (join.normalization !== undefined) {
    const equivalent = (op: string, i: number) => {
      const value = String(row[join.child_columns[i]]);
      return op === 'identity' || op === 'cast_varchar' ||
        (value === value.trim() && (op === 'nonempty' || (op === 'upper' && value === value.toUpperCase())));
    };
    for (const ops of [join.normalization?.child_transforms, join.normalization?.parent_transforms]) {
      if (!Array.isArray(ops) || ops.length !== join.child_columns.length || !ops.every(equivalent))
        return unavailable('This link requires a transformed key.');
    }
  }
  // Preserve declared date-to-text and canonical integer links. profileRoute checks the target range.
  const integer = /^U?(?:TINYINT|SMALLINT|INTEGER|BIGINT)$/;
  for (const [index, column] of join.child_columns.entries()) {
    const from = source.columns.find(c => c.name === column)?.type;
    const to = target.columns.find(c => c.name === join.parent_columns[index])?.type;
    if (from && to && (from === to || (from === 'DATE' && to === 'VARCHAR'))) continue;
    if (from && to && integer.test(to) &&
        (integer.test(from) || (from === 'VARCHAR' && /^(?:0|-?[1-9]\d*)$/.test(String(row[column]))))) continue;
    return unavailable('This reference requires an unverified type conversion.');
  }
  const filters = connectionFilters(join, source.id, row);
  if (!filters) return unavailable('This reference is incomplete.');
  // A valid reference can name an absent record. Only the exact target file proves that absence.
  if (!group && filters.length === 1 && target.members?.length === 1 && (target.memberCount ?? 1) === 1) {
    const {column, value} = filters[0];
    if (missingTargets.some(pin => pin.table === target.id && pin.column === column &&
      pin.sha256 === target.members[0].sha256 && pin.keys.includes(value))) {
      return unavailable('This record is absent from the selected publication.');
    }
  }
  return profileRoute(target, filters, group ? 'collection' : 'profile');
}

const origin = 'https://spicygov.ai';
const badLink = () => unavailable('Use a complete SpicyGov profile or collection link.');

/** A rejected link must never fall back to the default Explorer dataset. */
export function parseProfileHref(tables: Dataset[], input: string): ProfileRoute {
  if (input.length > MAX_HREF + origin.length || !/^(?:https:\/\/spicygov\.ai\/|\/)?\?/.test(input) ||
      /[\u0000-\u001f\u007f#]/.test(input)) return badLink();
  try {
    // URLSearchParams otherwise silently replaces malformed percent-encoded UTF-8.
    decodeURIComponent(input);
    const params = new URL(input, origin).searchParams;
    const view = params.get('view');
    if (params.size !== 3 || !params.has('table') || !params.has('where') ||
        (view !== 'profile' && view !== 'collection')) return badLink();
    const matches = tables.filter(t => t.id === params.get('table'));
    if (matches.length !== 1) return unavailable('Choose an available dataset.');
    const filters = parseExact(params.get('where')!, false, {maxDepth: 2});
    if (!Array.isArray(filters) || !filters.every(literal)) return badLink();
    const old = view === 'profile' && legacyCboTable(matches[0],filters);
    return profileRoute(old || matches[0], filters, view);
  } catch {
    return badLink();
  }
}

const formats = [
  {id: organizations, column:'org_id', pattern:organizationId},
  {id: 'members', column: 'bioguide_id', pattern: /^[A-Z]\d{6}$/},
  // Historical fractions belong to the profile ID. Keep publisher link syntax separate.
  {id: 'congress_bills', column: 'bill_id', pattern: new RegExp(`^(?:${grammar.billIdentity})½?$`)},
];

/** Unknown or overlapping formats require explicit dataset selection, never a search across tables. */
export function resolveProfileInput(tables: Dataset[], input: string): ProfileRoute {
  const value = input.trim();
  if (/^(?:[/?]|https?:)/i.test(value)) return parseProfileHref(tables, value);
  if (!value || value.length > MAX_VALUE) return unavailable('Enter an identifier within the supported length.');
  const candidates = formats.filter(f => f.pattern.test(value));
  if (candidates.length !== 1) return {kind: 'choose', reason: 'Choose the identifier type and supply its key fields.'};
  const {id, column} = candidates[0];
  const matches = tables.filter(t => t.id === id);
  if (matches.length !== 1) return unavailable('This identifier has no unique dataset in this publication.');
  return profileRoute(matches[0], [{column, value}]);
}
