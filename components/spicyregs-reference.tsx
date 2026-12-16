import { useEffect, useState } from 'react';
import { ExternalLink, Table2 } from 'lucide-react';
import { Button } from './ui/button';
import { NativeSelect } from './ui/native-select';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from './ui/sheet';
import {
  readReferencePage, referenceTables, sourceLink, type ReferencePage, type ReferenceTable, type ReferenceVersion,
} from '../lib/spicyregs-reference';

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
  return <>
    {rows.length ? <div className="overflow-auto rounded-lg border bg-white" tabIndex={0} role="region" aria-label={table.label}>
      <table className="w-full whitespace-nowrap text-left text-sm tabular-nums">
        <caption className="sr-only">{table.label} from SpicyRegs</caption>
        <thead className="bg-secondary"><tr>
          {Object.values(table.fields).map(name => <th className="px-4 py-3 font-medium" scope="col" key={name}>{name}</th>)}
        </tr></thead>
        <tbody>{rows.map((row, index) => <tr className="border-t" key={index}>
          {row.map((value, column) => <td className="px-4 py-3" key={column}>{value}</td>)}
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
      View source in DDK <ExternalLink size={14} aria-hidden="true" />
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
    <SheetTrigger className="sidebar-foot text-primary hover:underline">
      <Table2 size={16} aria-hidden="true" /> SpicyRegs reference tables
    </SheetTrigger>
    <SheetContent className="w-full overflow-y-auto sm:max-w-3xl">
      <SheetHeader className="px-5 pt-8 pr-10">
        <SheetTitle className="font-serif text-2xl">SpicyRegs reference tables</SheetTitle>
        <SheetDescription>
          These live counts come from Civic Tech DC’s SpicyRegs. SpicyGov keeps its own counts separately.
        </SheetDescription>
      </SheetHeader>
      <Picker />
    </SheetContent>
  </Sheet>;
}
