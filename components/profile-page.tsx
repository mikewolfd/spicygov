import { useEffect, useRef, useState } from 'react';
import { PublicationChanged } from '../lib/prepared-objects';
import { currentSources, readPreparedPage } from '../lib/prepared-tables';
import { ScoreProvider } from './profiles/scorecard-results';
import { ProfileView } from './profiles/profile-view';
import { profileSections, sectionBinding, sectionRequest } from '../lib/profile-sections';
import type { ProfilePageProps, SectionPage } from '../lib/profile-types';
import type { Dataset } from '../lib/catalog';

// A prepared cursor is a page number. A worker cursor is a physical row offset.
type Position = {cursor: number; previous: number[]; pinned?: Dataset; prepared?: {count:number; etag:string}};
const start: Position = {cursor: 0, previous: []};

function withVersion(table: Dataset, etag: string): Dataset {
  return {...table, members:[{...table.members[0], etag}]};
}

// Explorer keys this component by the requested identity and source publication.
export function ProfilePage(props: ProfilePageProps) {
  const {route, collection, row, table, lookup, busy, error} = props;
  const ready = !busy && !error && (route.kind === 'collection' || !!props.preparedTable || !!props.previews || lookup?.status === 'found');
  const sections = ready ? profileSections(collection, route, row) : [];
  const [selected, select] = useState<string>(() => {
    if (typeof window === 'undefined' || !('href' in route)) return;
    const saved = window.history.state?.profileSection;
    return saved?.href === route.href && saved?.generation === table?.artifactDigest ? saved.id : undefined;
  });
  // Opening a publisher's member entry should show the scores immediately.
  const defaultSection = table?.id === 'scorecard_members' ? 'scorecard_member_ratings' : undefined;
  const active = route.kind === 'collection' ? sections[0] : sections.find(s => s.id === (selected ?? defaultSection));
  const target = active?.unavailable ? undefined : active;
  const previewVersion = target && props.previews?.[target.id]?.etag;
  const expected = target?.preparedIndex ? props.preparedTable?.counts[target.preparedIndex] : undefined;
  const manifest = target?.preparedIndex && (route.kind === 'collection' || expected !== undefined)
    ? props.tableManifest : undefined;
  const relatedVersion = target && expected !== undefined ? props.preparedTable?.etags?.[target.table.id] : undefined;
  const parentVersion = table && relatedVersion ? props.preparedTable?.etags?.[table.id] : undefined;
  const indexed = props.preparedTable?.indexedSource;
  const identity = JSON.stringify([indexed?.members.map(m => m.etag), manifest, expected, parentVersion, relatedVersion, previewVersion, 'href' in route && route.href, table?.artifactDigest, target && sectionBinding(target)]);
  // Invalidate only the result and cursor. Keep the section controls mounted for keyboard users.
  const [requestPosition, setPosition] = useState({identity, position: start});
  const position = requestPosition.identity === identity ? requestPosition.position : start;
  const move = (position: Position) => setPosition({identity, position});
  const [result, setResult] = useState<{identity:string; page:SectionPage}>();
  const page = result?.identity === identity ? result.page : undefined;
  const next = useRef<Position | undefined>(undefined);
  const cancel = useRef<() => void>(() => {});
  useEffect(() => {
    if (!target) return;
    const show = (page: SectionPage) => setResult({identity, page});
    const controller = new AbortController();
    const {signal} = controller;
    let worker: Worker | undefined;
    let empty: SectionPage = {id: target.id, status: 'loading', rows: [], done: false,
      progress: position.pinned ? position.cursor : 0, hasPrevious: position.previous.length > 0};
    const dispose = () => {
      controller.abort();
      worker?.terminate();
    };
    const finish = (result: SectionPage) => {
      if (signal.aborted) return;
      dispose();
      show(result);
    };
    cancel.current = () => finish({...empty, status: 'stopped'});
    next.current = undefined;
    show(empty);
    const read = async () => {
      let scan = position;
      if (manifest && !position.pinned) {
        const timeout = AbortSignal.any([signal, AbortSignal.timeout(1500)]);
        const expired = new Promise<undefined>(resolve =>
          timeout.addEventListener('abort', () => resolve(undefined), {once:true}));
        if (expected === 0) {
          // Empty lists have no page block. Renew the versions that supplied the overview count.
          if (!table || !props.preparedTable?.etags) throw new PublicationChanged();
          const checked = currentSources([table,target.table],props.preparedTable.etags,timeout,true);
          if (await Promise.race([expired,checked])) return finish({...empty,status:'ready',count:0,done:true});
        } else {
          const result = await Promise.race([expired, readPreparedPage(collection,target,manifest,
            position.cursor,position.prepared?.count ?? expected,timeout)]);
          if (result && !signal.aborted) {
            if (!result.done) next.current = {cursor:position.cursor + 1,
              previous:[...position.previous,position.cursor], prepared:{count:result.count,etag:result.etag}};
            return finish({...empty,...result,status:'ready'});
          }
        }
        if (signal.aborted) return;
        // A row offset cannot continue a page index. Discard the old count and
        // history, then start at the beginning of the same publication.
        scan = start;
        empty = {...empty, hasPrevious:false, restarted:position.prepared !== undefined};
        show(empty);
      }
      const etag = position.prepared?.etag ?? relatedVersion ?? previewVersion;
      // A self-reference must keep the versions that supplied the overview.
      const pinned = scan.pinned ?? (indexed?.id === target.table.id ? indexed :
        etag ? withVersion(target.table,etag) : undefined);
      const parent = indexed ?? (table && parentVersion ? withVersion(table,parentVersion) : undefined);
      const request = await sectionRequest(target, scan.cursor, pinned, signal, parent);
      if (signal.aborted) return;
      worker = new Worker(new URL('../lib/parquet.worker.ts', import.meta.url), {type: 'module'});
      worker.onerror = () => finish({...empty, status: 'error', error: 'The record reader stopped.'});
      worker.onmessage = ({data}) => {
        if (signal.aborted) return;
        if (data.type === 'progress') show({...empty, progress: data.scanned});
        if (data.type === 'error') finish({...empty, status: 'error', error: data.message});
        if (data.type === 'result') {
          if (!data.done) next.current = {cursor: data.cursor, pinned: request.table,
            previous: [...scan.previous, scan.cursor]};
          finish({...empty, status: 'ready', rows: data.rows, done: data.done, progress: data.cursor});
        }
      };
      worker.postMessage(request);
    };
    read().catch(e => finish({...empty, status: 'error', error: e.message}));
    return dispose;
  }, [identity, position]);

  function chooseSection(id: string) {
    if (target?.id === id) return;
    move(start);
    setResult(undefined);
    select(id);
    if ('href' in route) {
      const profileSection = {href: route.href, generation: table?.artifactDigest, id};
      window.history.replaceState({...window.history.state, profileSection}, '');
    }
  }

  return <ScoreProvider collection={collection} table={ready ? table?.id : undefined} row={row} section={target?.table.id}>
    <ProfileView {...props} sections={sections} page={page} onSelect={chooseSection}
    onStopSection={() => cancel.current()} onRetrySection={() => move({...position})}
    onNext={() => {if (next.current) move(next.current);}}
    onPrevious={() => {
      const previous = position.previous.at(-1);
      if (previous !== undefined) move({cursor: previous, previous: position.previous.slice(0,-1),
        pinned: position.pinned, prepared: position.prepared});
    }}/></ScoreProvider>;
}
