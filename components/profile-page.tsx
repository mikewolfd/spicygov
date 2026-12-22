import { dashboardListId, readDashboardPage } from '../lib/prepared-lists';
import { useDashboardContext } from './profiles/dashboard-context';
import { useEffect, useRef, useState } from 'react';
import { PublicationChanged } from '../lib/prepared-objects';
import { currentSources, readPreparedPage } from '../lib/prepared-tables';
import { ProfileView } from './profiles/profile-view';
import { entityRedirects, organizations } from '../lib/organization-profiles';
import {
  lookupOrganizationForAward,
  searchOrganizationsWithReader,
  type AwardOrganizationResolution,
  type OrganizationRedirect,
} from '../lib/organization-search';
import { profileSections, sectionBinding, sectionRequest } from '../lib/profile-sections';
import { scorecardPage, scoreRequest } from '../lib/scorecard-results';
import type { ProfilePageProps, SectionPage } from '../lib/profile-types';
import type { Dataset } from '../lib/catalog';

// A prepared cursor is a page number. A worker cursor is a physical row offset.
type Position = {cursor: number; previous: number[]; pinned?: Dataset; dashboardCount?: number; prepared?: {count:number; etag:string}};
const listPin=import.meta.env?.VITE_DASHBOARD_LISTS;
const scorePin=import.meta.env?.VITE_SCORECARD_RELEASE;
const start: Position = {cursor: 0, previous: []};

function withVersion(table: Dataset, etag: string): Dataset {
  return {...table, members:[{...table.members[0], etag}]};
}

// Explorer keys this component by the requested identity and source publication.
export function ProfilePage(props: ProfilePageProps) {
  const {route, collection, row, table, lookup, busy, error} = props;
  const ready = !busy && !error && (route.kind === 'collection' || !!props.preparedTable || !!props.previews || lookup?.status === 'found');
  const sections = ready ? profileSections(collection, route, row) : [];
  const [selected, select] = useState<string | undefined>(() => {
    if (props.initialSection) return props.initialSection;
    if (typeof window === 'undefined' || !('href' in route)) return;
    const saved = window.history.state?.profileSection;
    return saved?.href === route.href && saved?.generation === table?.artifactDigest ? saved.id : undefined;
  });
  const [selectedCongress, setSelectedCongress] = useState<number | undefined>(() => props.initialCongress);
  // Sync external URL-driven tab/congress changes (e.g. popstate) into local state.
  useEffect(() => {
    if (props.initialSection !== undefined) select(props.initialSection || undefined);
  }, [props.initialSection]);
  useEffect(() => {
    setSelectedCongress(props.initialCongress);
  }, [props.initialCongress]);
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
  const list = listPin && table && target && route.kind==='profile' && dashboardListId(table,target);
  const binding = list && JSON.stringify([listPin,list,sectionBinding(target!),table?.artifactDigest]);
  const supplement=useDashboardContext(props,ready,listPin);
  const identity = JSON.stringify([binding,indexed?.members.map(m => m.etag), manifest, expected, parentVersion, relatedVersion, previewVersion, 'href' in route && route.href, table?.artifactDigest, target && sectionBinding(target)]);
  // Invalidate only the result and cursor. Keep the section controls mounted for keyboard users.
  const [requestPosition, setPosition] = useState({identity, position: start});
  const position = requestPosition.identity === identity ? requestPosition.position : start;
  const move = (position: Position) => setPosition({identity, position});
  const [result, setResult] = useState<{identity:string; page:SectionPage}>();
  const [organizationRedirect, setOrganizationRedirect] = useState<OrganizationRedirect | null | undefined>(undefined);
  const [awardResolution, setAwardResolution] = useState<AwardOrganizationResolution | undefined>(undefined);
  const page = result?.identity === identity ? result.page : undefined;
  useEffect(() => {
    setOrganizationRedirect(undefined);
    if (!ready || route.kind !== 'profile' || table?.id !== organizations || !row) return;
    if (row.status !== 'merged' && row.status !== 'duplicate') return;
    if (!collection.tables.some(t => t.id === entityRedirects)) return;
    const orgId = typeof row.org_id === 'string' ? row.org_id : '';
    if (!orgId) return;
    const controller = new AbortController();
    searchOrganizationsWithReader(collection.tables, orgId, { scheme: 'org_id', signal: controller.signal })
      .then(res => {
        if (controller.signal.aborted) return;
        setOrganizationRedirect(res.matches[0]?.redirect ?? null);
      })
      .catch(() => { if (!controller.signal.aborted) setOrganizationRedirect(null); });
    return () => controller.abort();
  }, [ready, route.kind, table?.id, row?.org_id, row?.status, collection.tables]);
  useEffect(() => {
    setAwardResolution(undefined);
    if (!ready || route.kind !== 'profile' || table?.id !== 'usaspending_transactions' || !row) return;
    const controller = new AbortController();
    lookupOrganizationForAward(collection.tables, row, controller.signal)
      .then(res => { if (!controller.signal.aborted) setAwardResolution(res); })
      .catch(() => {});
    return () => controller.abort();
  }, [ready, route.kind, table?.id, row?.transaction_key, row?.recipient_uei, row?.action_date, collection.tables]);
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
      if (scorePin && position.cursor === 0 && !position.previous.length && !position.pinned && !position.prepared &&
          scoreRequest(table?.id, row, target.table.id)) {
        // A scorecard list comes whole from the selected release. Otherwise the reader scans the links.
        const timeout = AbortSignal.any([signal, AbortSignal.timeout(4000)]);
        const list = await scorecardPage(scorePin, collection, table?.id, row, target, timeout).catch(() => undefined);
        if (signal.aborted) return;
        if (list) return finish({...empty, status: 'ready', ...list, done: true, count: list.rows.length});
      }
      let scan = position;
      if (binding && table && !position.pinned && !position.prepared && route.kind==='profile') {
        // History stores no rows, scanner offsets or trusted counts. Recheck the
        // requested page against this release, parent, section and live sources.
        const saved=window.history.state?.profileSection;
        const resume=position===start && saved?.href===route.href && saved?.id===target.id &&
          saved?.binding===binding && Number.isSafeInteger(saved.page) && saved.page>0 &&
          Number.isSafeInteger(saved.count) && saved.page*10<saved.count && saved.count<=target.table.rows;
        const cursor=resume ? saved.page : position.cursor;
        const value=target.filters[0].value;
        const timeout=AbortSignal.any([signal,AbortSignal.timeout(1500)]);
        const expired=new Promise<undefined>(resolve=>timeout.addEventListener('abort',()=>resolve(undefined),{once:true}));
        const hit=await Promise.race([expired,readDashboardPage(collection,table,target,value,cursor,listPin,timeout)]);
        if (signal.aborted) return;
        const remember=(page?:number,count?:number)=>{
          const profileSection={href:route.href,generation:table.artifactDigest,id:target.id,binding,page,count};
          window.history.replaceState({...window.history.state,profileSection},'');
        };
        if (hit && (resume ? saved.count===hit.count : position.dashboardCount===undefined || position.dashboardCount===hit.count)
            && (expected===undefined || expected===hit.count)) {
          if (!hit.done) next.current={cursor:cursor+1,previous:[],dashboardCount:hit.count};
          remember(cursor,hit.count);
          return finish({...empty,...hit,status:'ready',dashboard:true,hasPrevious:cursor>0,
            linkable:hit.rows.map(()=>true)});
        }
        remember();
        scan=start;
        empty={...empty,hasPrevious:false,
          fallback:resume ? 'saved' : position.dashboardCount !== undefined ? 'page' : 'list'};
        show(empty);
      } else if (manifest && !position.pinned) {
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
        empty = {...empty, hasPrevious:false, fallback:position.prepared ? 'page' : undefined};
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
    if ((selected ?? '') === id) return;
    move(start);
    setResult(undefined);
    select(id || undefined);
    props.onSectionChange?.(id);
    if ('href' in route && !props.onSectionChange) {
      const profileSection = {href: route.href, generation: table?.artifactDigest, id};
      window.history.replaceState({...window.history.state, profileSection}, '');
    }
  }

  function chooseCongress(congress?: number) {
    setSelectedCongress(congress);
    props.onCongressChange?.(congress);
  }

  return <ProfileView {...props} {...supplement} sections={sections} page={page}
    organizationRedirect={organizationRedirect} awardResolution={awardResolution}
    selectedCongress={selectedCongress} onSelectCongress={chooseCongress} onSelect={chooseSection}
    onStopSection={() => cancel.current()} onRetrySection={() => move({...position})}
    onNext={() => {if (next.current) move(next.current);}}
    onPrevious={() => {
      if (page?.dashboard && page.offset && page.count) {
        move({cursor:page.offset/10-1,previous:[],dashboardCount:page.count});
        return;
      }
      const previous = position.previous.at(-1);
      if (previous !== undefined) move({cursor: previous, previous: position.previous.slice(0,-1),
        pinned: position.pinned, prepared: position.prepared});
    }}/>;
}
