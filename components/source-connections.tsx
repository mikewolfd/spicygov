import { useRef, useState } from 'react';
import type { Dataset, Filter, Row, Join } from '../lib/catalog';
import { pretty, display, related, isIncomingJoin, joinTarget, connectionFilters, connectionLabel } from '../lib/catalog';
import {
  createCitationClickHandler,
  extractFieldInlineCitations,
  normalizeSemanticRole,
  parseMarkParam,
  rankBySemanticRole,
  resolveMarkRange,
  semanticRoleLabel,
  type CitationSemanticRole,
  type InlineCitationSpan,
  type ParsedOutgoingOccurrences,
  type SemanticRankTier,
  type TextRange,
} from '../lib/inline-citations';
import { at, readNavigationSource, forwardLinks, fccDocumentOutcome, type Connection, type Navigation, type Target } from '../lib/navigation';
import { extractRowEntityKeys, type ExtractedEntityKey } from '../lib/spicyentities';
import { resolveEntityFromLookupPack, type EntityLookupResult } from '../lib/spicyentities-lookup';
import { CitationPreviewLayer, RecordText, type CitationPreviewResolver } from './record-text';

export type RankedIncomingConnection =
  | {
      kind: 'join';
      key: string;
      join: Join;
      role: CitationSemanticRole;
      rank: SemanticRankTier;
      explicit: boolean;
    }
  | {
      kind: 'navigation';
      key: string;
      spec: Navigation;
      target: Target;
      targetIndex: number;
      role: CitationSemanticRole;
      rank: SemanticRankTier;
      explicit: boolean;
    };

/**
 * Unify and stably rank incoming/reverse joins and navigation citations by
 * semantic role (`defining` 0 -> `value` 1 -> `amending` 2 -> `guard`/`mention` 3
 * -> `reference` 4), compatible with Lane 7A (`spicyengine`) and Axiom
 * `source-citations.ts`. Untagged scalar joins default to `value` (rank 1) and
 * untagged navigation references default to `guard` (rank 3), preserving stable
 * legacy ordering while surfacing explicitly tagged authorities ahead of guards.
 */
export function rankIncomingConnections(
  incomingJoins: readonly Join[],
  incomingNavigation: readonly { s: Navigation; t: Target; i: number }[],
): RankedIncomingConnection[] {
  const items: RankedIncomingConnection[] = [
    ...incomingJoins.map((join, idx): RankedIncomingConnection => {
      const info = normalizeSemanticRole(join, 'value');
      return {
        kind: 'join',
        key: `join:${idx}`,
        join,
        role: info.role,
        rank: info.rank,
        explicit: info.explicit,
      };
    }),
    ...incomingNavigation.map(({ s, t, i }): RankedIncomingConnection => {
      const targetInfo = normalizeSemanticRole(t, 'guard');
      const info = targetInfo.explicit ? targetInfo : normalizeSemanticRole(s, 'guard');
      return {
        kind: 'navigation',
        key: `${s.id}:${i}`,
        spec: s,
        target: t,
        targetIndex: i,
        role: info.role,
        rank: info.rank,
        explicit: info.explicit,
      };
    }),
  ];
  return rankBySemanticRole(items, (item) => ({ rank: item.rank }));
}

type Props = {
  table: Dataset;
  catalog: Dataset[];
  row: Row;
  joins: Join[];
  navigation: Navigation[];
  onOpen: (id: string, filters: Filter[], connection?: Connection, detail?: boolean) => void;
  mark?: string | TextRange | null;
  markText?: string | null;
  inlineCitations?: readonly InlineCitationSpan[];
  parsedOutgoingOccurrences?: readonly ParsedOutgoingOccurrences[];
  resolveCitationPreview?: CitationPreviewResolver;
  enablePreviewLayer?: boolean;
};

export function FccDocumentReference({link,row,fieldAvailable}:{link:ReturnType<typeof forwardLinks>[number];row:Row;fieldAvailable:boolean}) {
  const outcome=fccDocumentOutcome(link.values[0],row,fieldAvailable);
  const filename=at(link.sourceElement,['filename']),description=at(link.sourceElement,['description']);
  return <>
    {typeof filename==='string'&&<small style={{whiteSpace:'pre-wrap'}}>Offered filename: {filename}</small>}
    {typeof description==='string'&&<small style={{whiteSpace:'pre-wrap'}}>Description: {description}</small>}
    <a href={link.values[0]} target="_blank" rel="noreferrer">Open offered document {link.sourceOrdinal!==undefined?link.sourceOrdinal+1:''}</a>
    <small>{outcome.message}{outcome.pageCount!==undefined&&` ${outcome.pageCount} ${outcome.pageCount===1?'page':'pages'}.`}</small>
    <small>File and text access: not verified.</small>
    {outcome.state==='recorded'&&<details><summary>Recorded details</summary>
      {outcome.sourceSha256&&<small style={{overflowWrap:'anywhere'}}>Recorded source byte SHA-256: {outcome.sourceSha256}</small>}
      {outcome.error&&<small>Reported error: {outcome.error}</small>}
      <small>This filing records an extraction outcome. These fields do not establish access to retained file bytes or extracted text.</small>
    </details>}
  </>;
}

function SpicyEntitiesLiveLookup({ item }: { item: ExtractedEntityKey }) {
  const [state, setState] = useState<
    | { status: 'idle' }
    | { status: 'loading' }
    | { status: 'done'; result: EntityLookupResult }
    | { status: 'error'; message: string }
  >({ status: 'idle' });

  async function handleResolve() {
    setState({ status: 'loading' });
    try {
      const result = await resolveEntityFromLookupPack(item.scheme.system, item.value);
      setState({ status: 'done', result });
    } catch (err) {
      setState({
        status: 'error',
        message: err instanceof Error ? err.message : 'Unable to reach SpicyEntities lookup pack.',
      });
    }
  }

  return (
    <div data-spicyentities-live-lookup="true">
      {state.status === 'idle' && (
        <button type="button" onClick={handleResolve}>
          <span>Resolve canonical identity<small>Queries published SpicyEntities lookup pack on demand</small></span>
        </button>
      )}
      {state.status === 'loading' && <small>Resolving canonical identity from SpicyEntities…</small>}
      {state.status === 'error' && (
        <small>
          SpicyEntities lookup unavailable ({state.message}).{' '}
          <button type="button" onClick={handleResolve}>Retry</button>
        </small>
      )}
      {state.status === 'done' && !state.result.resolved && (
        <small>No publishable match in SpicyEntities ({state.result.asOf ?? 'latest'}).</small>
      )}
      {state.status === 'done' && state.result.resolved && (
        <div>
          {state.result.entities.map((ent) => (
            <div key={ent.entity_id}>
              <p>
                <strong>{ent.canonical_name}</strong> <code>{ent.entity_id}</code>
                {ent.kind_detail ? ` · ${ent.kind_detail}` : ''}
                {ent.resolution_status && ent.resolution_status !== 'current' ? ` · ${ent.resolution_status}` : ''}
                {ent.current_successor_entity_ids.length > 0
                  ? ` → successors: ${ent.current_successor_entity_ids.join(', ')}`
                  : ''}
              </p>
              {ent.identifiers.length > 0 && (
                <small>
                  Cross-system IDs ({ent.identifier_count}):{' '}
                  {ent.identifiers.slice(0, 10).map((cid, idx) => (
                    <span key={`${cid.source_system}:${cid.source_identifier}`}>
                      {idx > 0 ? ' · ' : ''}
                      {cid.externalUrl ? (
                        <a href={cid.externalUrl} target="_blank" rel="noreferrer">
                          {cid.source_system}: {cid.source_identifier} ↗
                        </a>
                      ) : (
                        `${cid.source_system}: ${cid.source_identifier}`
                      )}
                    </span>
                  ))}
                </small>
              )}
            </div>
          ))}
          {state.result.witnessDecisions && state.result.witnessDecisions.length > 0 && (
            <small>
              Reviewed witness–lobbyist links (REF-085):{' '}
              {state.result.witnessDecisions
                .map((d) => `${d.decision}${d.lda_lobbyist_id ? ` (LDA ${d.lda_lobbyist_id})` : ''}`)
                .join(' · ')}
            </small>
          )}
        </div>
      )}
    </div>
  );
}

export function SourceConnections({
  table,
  catalog,
  row,
  joins,
  navigation,
  onOpen,
  mark,
  markText,
  inlineCitations,
  parsedOutgoingOccurrences,
  resolveCitationPreview,
  enablePreviewLayer = true,
}: Props) {
  const containerRef = useRef<HTMLDetailsElement | null>(null);
  const outgoing=navigation.filter(s=>s.source===table.id), incoming=navigation.flatMap(s=>s.targets.map((t,i)=>({s,t,i}))).filter(({t})=>t.table===table.id);
  const incomingJoins=related(table.id,joins).filter(join=>isIncomingJoin(join,table.id));
  const rankedIncoming = rankIncomingConnections(incomingJoins, incoming);
  const hasPassage = typeof row.record_entry_text === 'string' && row.record_entry_text.length > 0;
  const entityKeys = extractRowEntityKeys(row, table.id, catalog);
  if(!outgoing.length&&!rankedIncoming.length&&!hasPassage&&!entityKeys.length)return null;
  const current=row;

  // Reuse caller-parsed navigation source or parse each outgoing spec ONCE for
  // status display, forwardLinks, occurrences, and passage inline citations.
  const preParsedById = new Map(
    (parsedOutgoingOccurrences ?? []).map((entry) => [entry.spec.id, entry]),
  );
  const outgoingEntries = outgoing.map((s) => {
    const pre = preParsedById.get(s.id);
    const source =
      pre && pre.state !== undefined && pre.values !== undefined
        ? { state: pre.state, values: pre.values, occurrences: pre.occurrences as unknown[] }
        : readNavigationSource(s, current);
    return {
      spec: s,
      links: forwardLinks(s, current, source),
      state: source.state,
      occurrences: pre ? pre.occurrences : source.occurrences,
    };
  });

  const passageCitations: InlineCitationSpan[] = hasPassage
    ? inlineCitations !== undefined
      ? [...inlineCitations]
      : extractFieldInlineCitations(current, 'record_entry_text', outgoingEntries, { fromLabel: table.label })
    : [];

  const parsedMarkRange = typeof mark === 'string' ? parseMarkParam(mark) : mark ?? null;
  const passageMark = hasPassage
    ? resolveMarkRange(parsedMarkRange, current.record_entry_text as string, markText)
    : null;

  const handleCiteClick = passageCitations.some((c) => c.targetTable && c.filters)
    ? createCitationClickHandler(onOpen)
    : undefined;

  return <details ref={containerRef} className="record-connections" open>
    <summary>Source references</summary>
    <div className="record-join-list">
      {outgoingEntries.map(({ spec: s, links, state, occurrences })=>{
        return <div className="source-reference" key={s.id}>
          <p>{s.meaning}</p>
          {state==='ambiguous targets'&&<small>Ambiguous reference: each link is a separate candidate.</small>}
          {links.filter(link=>link.target.table!=='@value').map((link,i)=>link.target.table==='@url'?<div key={i}>
            {s.id==='fcc_filing_documents'&&s.source==='fcc_filings'?<FccDocumentReference link={link} row={row} fieldAvailable={table.columns.some(c=>c.name==='extraction_results')}/>:<><a href={link.values[0]} target="_blank" rel="noreferrer">Open offered document</a><small>Capture and text extraction are not established by this link.</small></>}
          </div>:<button key={i} disabled={!link.target.available||link.target.directions?.forward.available===false} onClick={()=>onOpen(link.target.table,link.filters,undefined,link.target.completeKey===true)}>
            <span>{catalog.find(t=>t.id===link.target.table)?.label??pretty(link.target.table)}<small>{link.target.columns.map((c,i)=>`${c}: ${link.values[i]}`).join(' · ')}</small></span>
            {!link.target.available&&<small>Target is not published</small>}
            {link.target.available&&<small>{link.target.completeKey?'Open record · checks for one exact match':'Show related records'}</small>}
          </button>)}
          {occurrences.length>0&&<details><summary>Source occurrences · {occurrences.length}</summary><ol>{occurrences.map((value,i)=><li key={i}><pre className="source-passage">{display(value)}</pre></li>)}</ol></details>}
          {!links.length&&<small>{!s.available?'Source fields are not published yet.':state==='stated'?'No complete, supported target key in this reference.':state==='empty'?'The source lists no references.':state==='unread'?'Not read yet.':state==='not stated'?'The read source states no reference.':state==='unknown read state'?'No reference is stored; the source read state is unknown.':state==='unresolved targets'?'No recorded target identity. See the interpretation and target statuses below.':state==='unsupported shape'?'The stored reference format is unsupported.':state}</small>}
        </div>;
      })}
      {hasPassage&&<details open={passageMark !== null ? true : undefined}><summary>Congressional Record source passage</summary><p>{String(current.record_granule_id??'')}</p><pre className="source-passage"><RecordText column="record_entry_text" value={current.record_entry_text} citations={passageCitations} mark={mark} markText={markText} readMarkFromUrl={mark === undefined} onCiteClick={handleCiteClick} /></pre></details>}
      {entityKeys.length>0&&<details open data-spicyentities-panel="true"><summary>Entity identifiers (SpicyEntities / RefSpec)</summary>
        {entityKeys.map((item)=><div className="source-reference" key={`${item.scheme.system}:${item.value}`}>
          <p>
            <strong>{item.scheme.label}:</strong> <code>{item.value}</code>{' '}
            <small>
              ({item.scheme.multiplicity==='once_per_entity'?'unique per entity':'shared/reusable identifier'})
            </small>
          </p>
          <div className="record-join-list">
            {item.tableHops.map((hop)=><button key={`${hop.table}:${item.value}`} onClick={()=>onOpen(hop.table,hop.filters)}>
              <span>{hop.label}<small>{hop.table} · {hop.filters[0]?.column}: {item.value}</small></span>
            </button>)}
            {item.congressionalTechUrl&&<a href={item.congressionalTechUrl} target="_blank" rel="noreferrer">Open in Congressional Tech ↗</a>}
            {item.externalUrl&&<a href={item.externalUrl} target="_blank" rel="noreferrer">Open authoritative {item.scheme.label} record ↗</a>}
          </div>
          <SpicyEntitiesLiveLookup item={item} />
        </div>)}
      </details>}
      {rankedIncoming.length>0&&<details open><summary>Records that reference this record</summary>
        {rankedIncoming.map((item)=>{
          if(item.kind==='join') {
            const join=item.join;
            const target=joinTarget(join,table.id), dataset=catalog.find(d=>d.id===target.id), filters=connectionFilters(join,table.id,row);
            return <button key={item.key} data-semantic-role={item.role} data-semantic-rank={String(item.rank)} disabled={!filters||!dataset||join.directions?.reverse.available===false} onClick={()=>{if(filters)onOpen(target.id,filters);}} title={join.reason||`Join on ${target.local.join(', ')}`}>
              <span>
                {connectionLabel(join,dataset?.label??pretty(target.id))}
                {item.explicit&&<span className="connection-role-badge" data-semantic-role={item.role}>{semanticRoleLabel(item.role)}</span>}
                <small>{!filters?'This row has no complete target key.':!dataset?'Source is not published.':join.directions?.reverse.available===false?'This connection is unavailable for the selected publication.':`Show related records · ${target.local.map(column=>`${column}: ${display(row[column])}`).join(' · ')}`}</small>
              </span>
            </button>;
          }
          const { spec: s, target: t, targetIndex: i } = item;
          const values=t.columns.map(c=>row[c]), complete=values.every(v=>v!=null&&['string','number','bigint'].includes(typeof v));
          return <button key={item.key} data-semantic-role={item.role} data-semantic-rank={String(item.rank)} disabled={!complete||!t.available||t.directions?.reverse.available===false} onClick={()=>onOpen(s.source,[],{id:s.id,target:i,values:values.map(String)})}>
            <span>
              {catalog.find(d=>d.id===s.source)?.label??pretty(s.source)}
              {item.explicit&&<span className="connection-role-badge" data-semantic-role={item.role}>{semanticRoleLabel(item.role)}</span>}
              <small>{!complete?'This row has no complete target key.':!t.available?'Source keys are not published.':'Show related records listing this exact key.'}</small>
            </span>
          </button>;
        })}
      </details>}
    </div>
    {enablePreviewLayer && <CitationPreviewLayer containerRef={containerRef} resolvePreview={resolveCitationPreview} />}
  </details>;
}
