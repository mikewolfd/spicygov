import type {Dataset, Filter, Row} from './catalog';
import policy from './profile-key-rules.json' with {type:'json'};

type Rule = {
  key: string[]; null?: string[]; empty?: string[]; separator?: string[];
  when?: Record<string,string[]>; nullGroups?: string[][];
  emptyEvents?: string[]; separatorEvents?: string[];
};

export const NULL_TAG = 'null:v1';

export function keyRule(id: string): Rule | undefined {
  if (policy.version === 1 && Object.hasOwn(policy.tables,id))
    return policy.tables[id as keyof typeof policy.tables];
}

export function ordinaryLiteral(value: string) {
  return value.length <= 2048 && !!value.trim() && !/[\u0000-\u001f\u007f\ud800-\udfff]/u.test(value);
}

/** Only a complete, reviewed key may use an exceptional value. A row may
 * carry additional evidence (the docket link source) unavailable in a URL. */
export function allowedKey(id: string, ordered: Filter[], row?: Row): boolean {
  if (ordered.every(f => !f.isNull && ordinaryLiteral(f.value))) return true;
  const rule = keyRule(id);
  if (!rule || rule.key.length !== ordered.length || !ordered.every((f,i) => rule.key[i] === f.column)) return false;
  const absent = ordered.filter(f => f.isNull).map(f => f.column);
  if (absent.length && rule.nullGroups &&
      !rule.nullGroups.some(group => group.length === absent.length && group.every(c => absent.includes(c)))) return false;
  if (row && rule.when && !Object.entries(rule.when).every(([c,allowed]) =>
      typeof row[c] === 'string' && allowed.includes(row[c]))) return false;
  const event = ordered.find(f => f.column === 'event_type')?.value ?? '';
  return ordered.every(({column,value,isNull}) => {
    if (isNull) return value === '' && rule.null?.includes(column);
    if (value === '') return rule.empty?.includes(column) && (!rule.emptyEvents || rule.emptyEvents.includes(event));
    if (ordinaryLiteral(value)) return true;
    return value.length <= 2048 && rule.separator?.includes(column) && rule.separatorEvents?.includes(event) &&
      value.includes('\u001f') && value.split('\u001f').every(ordinaryLiteral);
  });
}

/** Only the two known pre-source_file identities get a compatibility lookup.
 * Reuse the normal ambiguity check over the old columns, never pick a file. */
export function legacyCboTable(table: Dataset, filters: Filter[]): Dataset | undefined {
  const columns = table.id === 'cbo_revenue_detail' ? ['source_record_id'] :
    table.id === 'cbo_data_snapshots' ? ['dataset','vintage','file_type'] : undefined;
  const identity = table.recordIdentity;
  if (!columns || identity?.basis !== 'declared_main_key' || filters.length !== columns.length ||
      JSON.stringify(identity.columns) !== JSON.stringify([...columns,'source_file']) ||
      !columns.every(name => filters.some(f => f.column === name && !f.values && !f.isNull && ordinaryLiteral(f.value)))) return;
  return {...table,recordIdentity:{...identity,columns}};
}

export function displayFilter(filter: Filter) {
  return filter.isNull ? '(not reported)' : filter.value === '' ? '(empty)' : filter.value.replaceAll('\u001f','␟');
}
