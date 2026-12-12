import { useEffect, useRef, useState } from 'react';
import { ProfileView } from './profiles/profile-view';
import { profileSections, sectionBinding, sectionRequest } from '../lib/profile-sections';
import type { ProfilePageProps, SectionPage } from '../lib/profile-types';
import type { Dataset } from '../lib/catalog';

type Position = {cursor: number; previous: number[]; pinned?: Dataset};
const start: Position = {cursor: 0, previous: []};

// Explorer keys this component by the requested identity and source publication.
export function ProfilePage(props: ProfilePageProps) {
  const {route, collection, row, table, lookup, busy, error} = props;
  const ready = !busy && !error && (route.kind === 'collection' || !!props.previews || lookup?.status === 'found');
  const sections = ready ? profileSections(collection, route, row) : [];
  const [selected, select] = useState<string>(() => {
    if (typeof window === 'undefined' || !('href' in route)) return;
    const saved = window.history.state?.profileSection;
    return saved?.href === route.href && saved?.generation === table?.artifactDigest ? saved.id : undefined;
  });
  // Record pages read a related table only after the reader selects it.
  const active = route.kind === 'collection' ? sections[0] : sections.find(s => s.id === selected);
  const target = active?.unavailable ? undefined : active;
  const previewVersion = target && props.previews?.[target.id]?.etag;
  const identity = JSON.stringify([previewVersion, 'href' in route && route.href, table?.artifactDigest, target && sectionBinding(target)]);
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
    const empty: SectionPage = {id: target.id, status: 'loading', rows: [], done: false,
      progress: position.cursor, hasPrevious: position.previous.length > 0};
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
    // Reuse the overview's verified version in If-Match, even on the first page.
    const pinned = position.pinned ?? (previewVersion ? {...target.table,
      members:[{...target.table.members[0], etag:previewVersion}]} : undefined);
    sectionRequest(target, position.cursor, pinned, signal).then(request => {
      if (signal.aborted) return;
      worker = new Worker(new URL('../lib/parquet.worker.ts', import.meta.url), {type: 'module'});
      worker.onerror = () => finish({...empty, status: 'error', error: 'The record reader stopped.'});
      worker.onmessage = ({data}) => {
        if (signal.aborted) return;
        if (data.type === 'progress') show({...empty, progress: data.scanned});
        if (data.type === 'error') finish({...empty, status: 'error', error: data.message});
        if (data.type === 'result') {
          if (!data.done) next.current = {cursor: data.cursor, pinned: request.table,
            previous: [...position.previous, position.cursor]};
          finish({...empty, status: 'ready', rows: data.rows, done: data.done, progress: data.cursor});
        }
      };
      worker.postMessage(request);
    }).catch(e => finish({...empty, status: 'error', error: e.message}));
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

  return <ProfileView {...props} sections={sections} page={page} onSelect={chooseSection}
    onStopSection={() => cancel.current()} onRetrySection={() => move({...position})}
    onNext={() => {if (next.current) move(next.current);}}
    onPrevious={() => {
      const previous = position.previous.at(-1);
      if (previous !== undefined) move({cursor: previous, previous: position.previous.slice(0,-1),
        pinned: position.pinned});
    }}/>;
}
