import { useState, type FormEvent } from 'react';
import { ArrowRight, Search } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';
import {keyRule} from '../../lib/profile-key-rules';
import { pretty, type Dataset, type Filter } from '../../lib/catalog';
import { profileDisposition, profileRoute, profileScopes, resolveProfileInput } from '../../lib/profile-keys';
import type { NavigateProfile } from '../../lib/profile-types';

// A copied preview link should pass through the same strict parser as a production link.
export function resolveSearch(tables: Dataset[], input: string, origin: string) {
  const trimmed = input.trim();
  return resolveProfileInput(tables, trimmed.startsWith(origin + '/?') ? trimmed.slice(origin.length) : trimmed);
}

// Leaving a box blank omits a component. Only the explicit checkbox
// selects a record with a missing value (including SAM's default registration).
export function searchFields(table: Dataset, fields: string[], form: FormData) {
  const rule = keyRule(table.id);
  const filters: Filter[] = [];
  fields.forEach((column,i) => {
    const value = String(form.get('field-' + i) ?? '');
    if (form.has('missing-' + i) && rule?.null?.includes(column)) filters.push({column,value:'',isNull:true});
    else if (form.has('missing-' + i) && rule?.empty?.includes(column)) filters.push({column,value:''});
    else if (value) filters.push({column,value});
  });
  const grouped = filters.length === 1 && profileScopes(table).includes(filters[0].column);
  return profileRoute(table, filters, grouped ? 'collection' : 'profile');
}

function KeyField({dataset, column, index, initial, required}: {
  dataset:string; column:string; index:number; initial:string; required:boolean;
}) {
  const [missing,setMissing] = useState(false);
  const rule = keyRule(dataset);
  const label = pretty(column);
  const optional = rule?.null?.includes(column) || rule?.empty?.includes(column);
  return <div>
    <label>{label}
      <input name={'field-' + index} defaultValue={initial} required={required && !missing} disabled={missing}/>
    </label>
    {optional && <label className="key-absent">
      <input type="checkbox" name={'missing-' + index} checked={missing} onChange={e => setMissing(e.target.checked)}/>
      No {label}
    </label>}
  </div>;
}

export function IdSearch({tables, onNavigate, initialTable, onOpen, error}: {
  tables: Dataset[]; onNavigate: NavigateProfile; initialTable?: string; onOpen?: () => void; error?: string;
}) {
  const [open, setOpen] = useState(false);
  const [dataset, setDataset] = useState(initialTable ?? '');
  const [value, setValue] = useState('');
  const [message, setMessage] = useState('');
  const table = tables.find(t => t.id === dataset);
  const disposition = table && profileDisposition(table);
  const fields = disposition?.kind === 'record' ? disposition.columns : [];
  const scope = table ? profileScopes(table) : [];
  const ready = !error && tables.some(t => t.metadataState !== 'loading');
  const unavailable = dataset && disposition?.kind !== 'record';

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || unavailable) return;
    const form = new FormData(event.currentTarget);
    const route = table
      ? searchFields(table, fields, form)
      : resolveSearch(tables, value, window.location.origin);
    if ('reason' in route) {
      setMessage(route.kind === 'choose' ? 'Select a dataset to specify which ID you mean.' : route.reason);
      return;
    }
    setOpen(false);
    setMessage('');
    onNavigate(route.href);
  }

  return <Popover open={open} onOpenChange={next => {
    if (next) onOpen?.();
    setOpen(next);
  }}>
    <PopoverTrigger className="id-trigger" aria-label="Find by ID"><Search size={16}/><span>Find by ID</span></PopoverTrigger>
    <PopoverContent align="end" collisionPadding={12} className="id-search-panel" aria-label="Find by ID">
      <form onSubmit={submit} onChange={() => setMessage('')}>
        <h2>Find by ID</h2>
        {!dataset && <label>Member, bill or organization ID, or profile link
          <input type="search" placeholder="E000295, 119-s-4952 or org:096ecfb1a8ccc5b5" value={value} onChange={e => setValue(e.target.value)} required/>
        </label>}
        <label>Dataset
          <select value={dataset} onChange={e => setDataset(e.target.value)}>
            {unavailable && <option value={dataset} disabled>{dataset} (unavailable)</option>}
            <option value="">Detect member, bill or organization</option>
            {open && tables.filter(t => profileDisposition(t).kind === 'record').map(t =>
              <option key={t.id} value={t.id}>{t.label} ({t.id})</option>)}
          </select>
        </label>
        {fields.map((name, i) => <KeyField key={dataset + name} dataset={dataset} column={name}
          index={i} initial={i ? '' : value} required={!scope.length || scope.includes(name)}/>)}
        {scope.length > 0 && <p>Enter just the {pretty(scope[0])} to see all matching records.</p>}
        {(error || unavailable || message) && <p role="alert">{error || (unavailable ?
          'This dataset is unavailable. Choose another dataset.' : message)}</p>}
        <button className="profile-btn" disabled={!ready || !!unavailable}>{ready || error ? 'Look up ID' : 'Loading datasets…'} <ArrowRight size={16}/></button>
      </form>
    </PopoverContent>
  </Popover>;
}
