import { useEffect, useState } from 'react';
import { ExternalLink, Table2 } from 'lucide-react';
import { Button } from './ui/button';
import { NativeSelect } from './ui/native-select';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from './ui/sheet';
import {
  readReferencePage, referenceTables, sourceLink, type ReferencePage, type ReferenceTable, type ReferenceVersion,
} from '../lib/spicyregs-reference';

function displayValue(field: string, value: string) {
  if (value === '—') return value;
  if (field === 'baseline' || field === 'ratio') {
    const rounded = Number(value).toLocaleString('en-US', { maximumFractionDigits: 2 });
    return field === 'ratio' ? rounded + '×' : rounded;
  }
  return field.endsWith('_count') || field === 'recent_30d' ? BigInt(value).toLocaleString('en-US') : value;
}

type Request = { cursors: string[]; version?: ReferenceVersion };

function ReferenceRows({ table }: { table: ReferenceTable }) {
  const [request, setRequest] = useState<Request>({ cursors: [] });
  const [page, setPage] = useState<ReferencePage>();
  const [error, setError] = useState('');
  const { cursors } = request;
  function load(next: Request) {
    setPage(undefined);
    setError('');
    setRequest(next);
  }

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    readReferencePage(table, signal, request.version, request.cursors.at(-1)).then(
      result => { if (!signal.aborted) setPage(result); },
      cause => {
        if (!signal.aborted) setError(cause?.name === 'Error' ? cause.message : 'Could not reach SpicyRegs. Try again later.');
      },
    );
    return () => controller.abort();
  }, [table, request]);

  if (error) return <div role="alert">
    <p className="mb-3">{error}</p>
    <Button variant="outline" onClick={() => load({ cursors: [] })}>Start again</Button>
  </div>;
  if (!page) return <p role="status">Reading {table.label.toLowerCase()} from SpicyRegs…</p>;

  const { version, rows, nextCursor } = page;
  const fields = Object.keys(table.fields);
  return <>
    {rows.length ? <div className="overflow-auto rounded-lg border border-[var(--border)] bg-white" tabIndex={0} role="region" aria-label={table.label}>
      <table className="w-full text-right text-xs tabular-nums sm:text-sm">
        <caption className="sr-only">{table.label} from SpicyRegs</caption>
        <thead className="bg-secondary"><tr>
          {Object.values(table.fields).map(name => <th className="px-2 py-3 font-medium first:text-left sm:px-4" scope="col" key={name}>{name}</th>)}
        </tr></thead>
        <tbody>{rows.map((row, index) => <tr className="border-t border-[var(--border)]" key={index}>
          {row.map((value, column) => <td className="whitespace-nowrap px-2 py-3 first:text-left sm:px-4"
            key={column} title={value}>{displayValue(fields[column], value)}</td>)}
        </tr>)}</tbody>
      </table>
    </div> : <p role="status">{cursors.length ? 'No more rows in SpicyRegs.' : 'SpicyRegs reports no rows for this table.'}</p>}
    {(cursors.length > 0 || nextCursor) && <div className="flex items-center justify-between">
      <Button variant="outline" size="sm" disabled={!cursors.length}
        onClick={() => load({ version, cursors: cursors.slice(0, -1) })}>Previous</Button>
      <span role="status">Page {cursors.length + 1}</span>
      <Button variant="outline" size="sm" disabled={!nextCursor}
        onClick={() => nextCursor && load({ version, cursors: [...cursors, nextCursor] })}>Next</Button>
    </div>}
    <a className="inline-flex items-center gap-1 text-primary underline underline-offset-4"
      href={sourceLink(table, version)} target="_blank" rel="noopener noreferrer">
      Open live table in DDK <ExternalLink size={14} aria-hidden="true" />
    </a>
  </>;
}

function Picker() {
  const [table, setTable] = useState<ReferenceTable>();
  return <div className="flex flex-col gap-4 px-5 pb-6 text-sm">
    <NativeSelect aria-label="SpicyRegs table" value={table?.alias ?? ''}
      onChange={event => setTable(referenceTables.find(item => item.alias === event.target.value))}>
      <option value="">Choose a table…</option>
      {referenceTables.map(item => <option key={item.alias} value={item.alias}>{item.label}</option>)}
    </NativeSelect>
    {table && <>
      <p>{table.description}</p>
      <ReferenceRows key={table.alias} table={table} />
    </>}
  </div>;
}

export function SpicyRegsReference() {
  return <Sheet>
    <SheetTrigger className="sidebar-foot hover:underline">
      <Table2 size={16} aria-hidden="true" /> SpicyRegs reference tables
    </SheetTrigger>
    <SheetContent className="w-full overflow-y-auto sm:max-w-3xl">
      <SheetHeader className="px-5 pt-8 pr-10">
        <SheetTitle className="font-serif text-2xl">SpicyRegs reference tables</SheetTitle>
        <SheetDescription>
          Browse live counts from Civic Tech DC’s SpicyRegs. These figures stay separate from SpicyGov totals.
        </SheetDescription>
      </SheetHeader>
      <Picker />
    </SheetContent>
  </Sheet>;
}
