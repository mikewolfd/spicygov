import { useEffect, useState } from 'react';
import { loadCollection, type Collection } from './catalog';
import { loadingMetadata } from './metadata';

/**
 * Retain the last complete catalog while an intermediate main-only snapshot
 * (`publicationsPending: true`) is loading during a catalog refresh, so
 * in-flight scans on separately published or FEC-compatible tables keep their
 * binding until the refreshed catalog resolves.
 */
export function mergePendingCatalog(previous: Collection, incoming: Collection): Collection {
  if (!incoming.publicationsPending || previous.tables.length === 0) {
    return incoming;
  }
  if (!previous.publicationsPending) {
    return previous;
  }
  const incomingIds = new Set(incoming.tables.map((table) => table.id));
  const carriedSeparate = previous.tables.filter((table) => !incomingIds.has(table.id));
  if (carriedSeparate.length === 0) {
    return incoming;
  }
  return {
    ...incoming,
    tables: [...incoming.tables, ...carriedSeparate],
  };
}

export function useCollection(retry = 0, enabled = true) {
  const [collection, setCollection] = useState<Collection>({ tables: [], joins: [], metadata: loadingMetadata });
  const [error, setError] = useState('');
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    setError('');
    loadCollection(controller.signal, (partial) =>
      setCollection((previous) => mergePendingCatalog(previous, partial)),
    )
      .then(setCollection)
      .catch(error => {
        if (!controller.signal.aborted) setError(error.message);
      });
    return () => controller.abort();
  }, [retry, enabled]);
  return { ...collection, error };
}
