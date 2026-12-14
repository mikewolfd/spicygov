import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Collection, Dataset, Filter, Row } from './catalog';
import { readPreparedProfile, readPreparedTable, type PreparedProfile, type PreparedTableRecord } from './prepared-profiles';
import { parseProfileHref, type ProfileRoute } from './profile-keys';
import tablePolicy from './profile-table-policy.json';
import { subjectBinding } from './reader-binding';
import type { LookupResult } from './record-lookup';

type ProfileReader = (
  collection: Collection,
  table: Dataset,
  filters: Filter[],
  signal: AbortSignal,
) => Promise<PreparedProfile | PreparedTableRecord | undefined>;

type RecordState = {
  binding: string;
  row: Row | null;
  busy: boolean;
  error?: string;
  lookup?: LookupResult;
  progress?: number;
  previews?: PreparedProfile['sections'];
  preparedTable?: PreparedTableRecord;
};

const profileManifest = import.meta.env?.VITE_PREPARED_PROFILES_SHA256;
const tableManifest = import.meta.env?.VITE_PREPARED_TABLES_SHA256;
const indexManifest = import.meta.env?.VITE_PREPARED_INDEX_SHA256;

const readProfile: ProfileReader | undefined = profileManifest
  ? (collection, table, filters, signal) => readPreparedProfile(collection, table, filters, profileManifest, signal)
  : undefined;

const readTable: ProfileReader | undefined = tableManifest
  ? (collection, table, filters, signal) => readPreparedTable(collection, table, filters, tableManifest, signal)
  : undefined;

const readIndex: ProfileReader | undefined = indexManifest
  ? async (collection, table, filters, signal) => {
      const { readProfileIndex } = await import('./profile-index');
      return readProfileIndex(collection, table, filters, indexManifest, signal);
    }
  : undefined;

function preparedBinding(collection: Collection, id: string, manifest?: string) {
  const children = manifest
    ? tablePolicy.relations.filter(r => r.parent === id).map(r => r.child)
    : id === 'members'
      ? ['member_terms', 'congress_bills']
      : ['bill_actions'];
  const dependencies = new Set([id, ...children]);
  return [
    manifest,
    collection.tables
      .filter(t => dependencies.has(t.id))
      .map(t => [
        subjectBinding(t),
        t.bytes,
        t.metadataState,
        t.recordIdentity,
        t.category,
        t.family,
        t.prefix,
        t.memberManifest,
        t.memberCount,
      ]),
    collection.joins.filter(j => j.parent === id && children.includes(j.child)),
  ];
}

export type LoadedProfile = {
  route?: ProfileRoute;
  table?: Dataset;
  tableManifest?: string;
  activeBinding?: string;
  row: Row | null;
  previews?: PreparedProfile['sections'];
  preparedTable?: PreparedTableRecord;
  lookup?: LookupResult;
  progress: number;
  busy: boolean;
  error: string;
  retry: () => void;
  stop: () => void;
  continueLookup: () => void;
};

/**
 * Load a profile or collection route for inline rendering inside /search/,
 * matching Explorer's prepared-profile -> prepared-table -> prepared-index -> worker lookup pipeline.
 */
export function useProfileLoader(
  collection: Collection,
  openHref: string | undefined,
  catalogError: string,
  onReloadCatalog: () => void,
): LoadedProfile {
  const [recordState, setRecord] = useState<RecordState | null>(null);
  const [scanRetry, setScanRetry] = useState(0);
  const pendingProfile = useRef<AbortController | null>(null);
  const lookupWorker = useRef<Worker | null>(null);
  const lookupRunning = useRef(false);

  const profilePending = !catalogError && (collection.publicationsPending || collection.metadata?.state === 'loading');
  const route: ProfileRoute | undefined = useMemo(() => {
    if (!openHref) return undefined;
    if (profilePending) return { kind: 'unavailable', reason: 'Checking the publication…' };
    return parseProfileHref(collection.tables, openHref);
  }, [openHref, profilePending, collection.tables]);

  const table = route && 'id' in route ? collection.tables.find(t => t.id === route.id) : undefined;

  const tablePin =
    table &&
    route &&
    'href' in route &&
    Object.hasOwn(route.kind === 'collection' ? tablePolicy.groups : tablePolicy.tables, table.id)
      ? tableManifest
      : undefined;

  let prepared: ProfileReader | undefined;
  let indexPin: string | undefined;
  if (route?.kind === 'profile' && table) {
    if (table.id === 'members' || table.id === 'congress_bills') prepared = readProfile;
    else if (Object.hasOwn(tablePolicy.tables, table.id)) prepared = tablePin ? readTable : undefined;
    else if (indexManifest) {
      indexPin = indexManifest;
      prepared = readIndex;
    }
  }

  const collectionRef = useRef(collection);
  collectionRef.current = collection;

  const previewBinding = useMemo(
    () => (table && (prepared || tablePin) ? preparedBinding(collectionRef.current, table.id, tablePin ?? indexPin) : undefined),
    [collection.tables, collection.joins, table, prepared, tablePin, indexPin],
  );

  const activeBinding =
    table && route && 'href' in route
      ? JSON.stringify([subjectBinding(table), table.recordIdentity, route.href, previewBinding])
      : undefined;

  const activeBindingRef = useRef(activeBinding);
  useLayoutEffect(() => {
    activeBindingRef.current = activeBinding;
    return () => {
      activeBindingRef.current = undefined;
    };
  }, [activeBinding]);

  const disposeLookup = useCallback(() => {
    pendingProfile.current?.abort();
    pendingProfile.current = null;
    const worker = lookupWorker.current;
    if (!worker) return;
    worker.onmessage = null;
    worker.onerror = null;
    lookupRunning.current = false;
    lookupWorker.current = null;
    worker.terminate();
  }, []);

  const stopLookup = useCallback(() => {
    if (pendingProfile.current || lookupRunning.current) {
      disposeLookup();
      return;
    }
    const worker = lookupWorker.current;
    if (!worker) return;
    worker.onmessage = null;
    worker.onerror = null;
  }, [disposeLookup]);

  const routeRef = useRef(route);
  routeRef.current = route;
  const tableRef = useRef(table);
  tableRef.current = table;
  const preparedRef = useRef(prepared);
  preparedRef.current = prepared;

  const findRecord = useCallback(
    (cursor = 0, positions: number[] = []) => {
      const currentTable = tableRef.current;
      const currentRoute = routeRef.current;
      const binding = activeBindingRef.current;
      if (!currentTable || !binding || currentRoute?.kind !== 'profile') return;
      if (lookupRunning.current) stopLookup();
      setRecord({ binding, row: null, busy: true, progress: cursor });
      const worker =
        lookupWorker.current ?? new Worker(new URL('./parquet.worker.ts', import.meta.url), { type: 'module' });
      lookupWorker.current = worker;
      lookupRunning.current = true;
      const isCurrent = () =>
        lookupWorker.current === worker &&
        worker.onmessage === onMessage &&
        lookupRunning.current &&
        activeBindingRef.current === binding;
      const onMessage = (event: MessageEvent) => {
        if (!isCurrent()) return;
        const data = event.data;
        if (data.type === 'progress') setRecord({ binding, row: null, busy: true, progress: data.scanned });
        if (data.type === 'lookup') {
          setRecord({ binding, row: data.row ?? null, busy: false, lookup: data });
          lookupRunning.current = false;
        }
        if (data.type === 'error') {
          setRecord({ binding, row: null, busy: false, error: data.message });
          lookupRunning.current = false;
        }
      };
      worker.onmessage = onMessage;
      worker.onerror = () => {
        if (!isCurrent()) return;
        setRecord({ binding, row: null, busy: false, error: 'The record lookup stopped. Retry this lookup.' });
        disposeLookup();
      };
      worker.postMessage({ type: 'lookup', table: currentTable, filters: currentRoute.filters, cursor, positions });
    },
    [stopLookup, disposeLookup],
  );

  useEffect(() => {
    disposeLookup();
    setRecord(null);
  }, [activeBinding, table?.id, table?.fecCompatibility?.sha256, disposeLookup]);

  useEffect(() => {
    const currentRoute = routeRef.current;
    const currentTable = tableRef.current;
    const currentPrepared = preparedRef.current;
    if (currentRoute?.kind !== 'profile') return;
    if (!currentTable || currentTable.recordsAvailable === false || currentTable.metadataState === 'loading') return;
    if (currentPrepared && activeBinding) {
      const controller = new AbortController();
      pendingProfile.current = controller;
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(1500)]);
      setRecord({ binding: activeBinding, row: null, busy: true });
      const expired = new Promise<undefined>(resolve =>
        signal.addEventListener('abort', () => resolve(undefined), { once: true }),
      );
      const read = currentPrepared(collectionRef.current, currentTable, currentRoute.filters, signal).catch(() => undefined);
      Promise.race([expired, read]).then(result => {
        if (pendingProfile.current !== controller || activeBindingRef.current !== activeBinding) return;
        pendingProfile.current = null;
        if (!result || signal.aborted) {
          findRecord();
          return;
        }
        setRecord({
          binding: activeBinding,
          row: result.row,
          busy: false,
          ...('sections' in result ? { previews: result.sections } : { preparedTable: result }),
        });
      });
    } else {
      findRecord();
    }
    return () => stopLookup();
  }, [activeBinding, route?.kind, table?.metadataState, scanRetry, findRecord, stopLookup]);

  useEffect(() => () => disposeLookup(), [disposeLookup]);

  const activeRecordState = recordState?.binding === activeBinding ? recordState : null;

  const stop = useCallback(() => {
    stopLookup();
    if (!activeBinding) return;
    setRecord(prev =>
      prev?.binding === activeBinding
        ? { ...prev, busy: false, error: 'Profile check stopped.' }
        : { binding: activeBinding, row: null, busy: false, error: 'Profile check stopped.' },
    );
  }, [stopLookup, activeBinding]);

  const retry = useCallback(() => {
    if (catalogError) {
      onReloadCatalog();
    }
    setScanRetry(n => n + 1);
  }, [catalogError, onReloadCatalog]);

  const continueLookup = useCallback(() => {
    const lookup = activeRecordState?.lookup;
    findRecord(lookup?.cursor, lookup?.positions);
  }, [activeRecordState?.lookup, findRecord]);

  return {
    route,
    table,
    tableManifest: tablePin,
    activeBinding,
    row: activeRecordState?.row ?? null,
    previews: activeRecordState?.previews,
    preparedTable: activeRecordState?.preparedTable,
    lookup: activeRecordState?.lookup,
    progress: activeRecordState?.progress ?? 0,
    busy: Boolean(
      profilePending ||
        activeRecordState?.busy ||
        (route?.kind === 'profile' && !activeRecordState && !catalogError),
    ),
    error: catalogError || activeRecordState?.error || '',
    retry,
    stop,
    continueLookup,
  };
}
