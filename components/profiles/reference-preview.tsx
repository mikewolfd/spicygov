import {useEffect, useState} from 'react';
import type {Collection, Dataset, Row} from '../../lib/catalog';
import {readPreparedProfile, readPreparedTable} from '../../lib/prepared-profiles';
import {opaqueIdentifier, profileDetails} from '../../lib/profile-details';
import {parseProfileHref} from '../../lib/profile-keys';
import policy from '../../lib/profile-table-policy.json' with {type:'json'};
import {recordTitle, text} from './record-links';

// Match Explorer's reader selection. A refused summary never starts a raw lookup.
function previewReader(id:string) {
  if (id==='members' || id==='congress_bills')
    return {pin:import.meta.env?.VITE_PREPARED_PROFILES_SHA256, read:readPreparedProfile};
  if (Object.hasOwn(policy.tables,id))
    return {pin:import.meta.env?.VITE_PREPARED_TABLES_SHA256, read:readPreparedTable};
  return {pin:import.meta.env?.VITE_PREPARED_INDEX_SHA256,
    read:async (...args:Parameters<typeof readPreparedTable>) =>
      (await import('../../lib/profile-index')).readProfileIndex(...args)};
}

export async function loadReference(collection:Collection, href:string, signal:AbortSignal) {
  const route=parseProfileHref(collection.tables,href);
  if (route.kind!=='profile' || signal.aborted) return;
  const table=collection.tables.find(t=>t.id===route.id);
  if (!table) return;
  const {pin,read}=previewReader(table.id);
  if (!pin) return;
  const hit=await read(collection,table,route.filters,pin,signal);
  if (hit && !signal.aborted) return {table,row:hit.row};
}

export function ReferenceSummary({table,row,label}:{table:Dataset;row:Row;label:string}) {
  const person=table.id==='members' || table.id==='court_people';
  const name=person ? text(row.name_official_full) ||
    [row.name_first,row.name_middle,row.name_last,row.name_suffix].filter(Boolean).join(' ') : '';
  const title=name || recordTitle(table,row);
  const heading=title!==label && title!==table.label && !title.startsWith(table.label+' · ') &&
    !opaqueIdentifier(title) ? title : '';
  const facts=profileDetails(table,row).filter(f=>f.value!==label && f.value!==heading &&
    !opaqueIdentifier(f.value) && !/\bID\b/i.test(f.label) &&
    !(person && /^Name\b/i.test(f.label))).slice(0,3);
  if (!heading && !facts.length) return <p className="profile-muted">Open the linked record for more detail.</p>;
  return <>
    {heading && <strong>{heading}</strong>}
    {!!facts.length && <dl className="profile-facts">{facts.map(({label,value})=>
      <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}
  </>;
}

type Props={collection:Collection;href:string;label:string};
function ExpandedSummary({collection:{tables,joins,metadata},href,label}:Props) {
  const [result,setResult]=useState<{source:Collection;href:string;hit:Awaited<ReturnType<typeof loadReference>>}>();
  useEffect(()=>{
    const controller=new AbortController();
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(5000)]);
    const source={tables,joins,metadata};
    loadReference(source,href,signal).catch(()=>undefined).then(hit=>{
      if (!controller.signal.aborted) setResult({source,href,hit});
    });
    return ()=>controller.abort();
  },[tables,joins,metadata,href]);
  if (!result || result.href!==href || result.source.tables!==tables || result.source.joins!==joins ||
      result.source.metadata!==metadata) return <p className="profile-muted">Checking the linked record…</p>;
  return result.hit ? <ReferenceSummary {...result.hit} label={label}/> :
    <p className="profile-muted">Couldn’t verify a summary. Open the linked record for details.</p>;
}

export function ReferencePreview({id,...props}:Props & {id:string}) {
  const [open,setOpen]=useState(false);
  if (!previewReader(id).pin) return null;
  return <details onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary>Show summary</summary>
    {open && <div aria-live="polite"><ExpandedSummary {...props}/></div>}
  </details>;
}
