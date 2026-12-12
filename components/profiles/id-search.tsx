import { useState, type FormEvent } from 'react';
import { ArrowRight, Search } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';
import { pretty, type Dataset } from '../../lib/catalog';
import { profileDisposition, profileRoute, profileScopes, resolveProfileInput } from '../../lib/profile-keys';
import type { NavigateProfile } from '../../lib/profile-types';

// A copied preview link should pass through the same strict parser as a production link.
export function resolveSearch(tables: Dataset[], input: string, origin: string) {
  const trimmed = input.trim();
  return resolveProfileInput(tables, trimmed.startsWith(origin + '/?') ? trimmed.slice(origin.length) : trimmed);
}

export function IdSearch({tables, onNavigate}: {tables: Dataset[]; onNavigate: NavigateProfile}) {
  const [open, setOpen] = useState(false);
  const [dataset, setDataset] = useState('');
  const [value, setValue] = useState('');
  const [message, setMessage] = useState('');
  const table = tables.find(t => t.id === dataset);
  const fields = table ? profileDisposition(table).columns : [];
  const scope = table ? profileScopes(table) : [];
  const ready = tables.some(t => t.metadataState !== 'loading');

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const filters = fields.map((column, i) => ({column, value: String(form.get('field-' + i) ?? '')}))
      .filter(f => f.value !== '');
    const grouped = filters.length === 1 && scope.includes(filters[0].column);
    const route = table
      ? profileRoute(table, filters, grouped ? 'collection' : 'profile')
      : resolveSearch(tables, value, window.location.origin);
    if ('reason' in route) {
      setMessage(route.kind === 'choose' ? 'Select a dataset to specify which ID you mean.' : route.reason);
      return;
    }
    setOpen(false);
    setMessage('');
    onNavigate(route.href);
  }

  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger className="id-trigger" aria-label="Find by ID"><Search size={16}/><span>Find by ID</span></PopoverTrigger>
    <PopoverContent align="end" collisionPadding={12} className="id-search-panel" aria-label="Find by ID">
      <form onSubmit={submit} onChange={() => setMessage('')}>
        <h2>Find by ID</h2>
        {!table && <label>Member ID, bill ID or profile link
          <input type="search" placeholder="E000295 or 119-s-4952" value={value} onChange={e => setValue(e.target.value)} required/>
        </label>}
        <label>Dataset
          <select value={dataset} onChange={e => setDataset(e.target.value)}>
            <option value="">Detect member or bill</option>
            {open && tables.filter(t => profileDisposition(t).kind === 'record').map(t =>
              <option key={t.id} value={t.id}>{t.label} ({t.id})</option>)}
          </select>
        </label>
        {fields.map((name, i) => <label key={dataset + name}>{pretty(name)}
          <input name={'field-' + i} defaultValue={i ? '' : value} required={!scope.length || scope.includes(name)}/>
        </label>)}
        {scope.length > 0 && <p>Enter just the {pretty(scope[0])} to see all matching records.</p>}
        {message && <p role="alert">{message}</p>}
        <button className="profile-btn" disabled={!ready}>{ready ? 'Look up ID' : 'Loading datasets…'} <ArrowRight size={16}/></button>
      </form>
    </PopoverContent>
  </Popover>;
}
