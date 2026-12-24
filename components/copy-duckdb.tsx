import { useMemo } from 'react';
import type { Dataset, Filter } from '../lib/catalog';
import { pinnedDuckdbSql } from '../lib/duckdb-query';
import { CopyButton } from './mcp-copy';

export function CopyDuckdbSql({sql, label = 'Copy pinned DuckDB httpfs SQL', text = 'Copy DuckDB SQL', title}: {
  sql?: string; label?: string; text?: string; title?: string;
}) {
  if (!sql) return null;
  return <div className="copy-duckdb" title={title ?? 'Immutable DuckDB httpfs query pinned to this release'}>
    <CopyButton key={sql} value={sql} text={text} copiedText="SQL copied"
      label={label} showValueOnError/>
  </div>;
}

export function CopyDuckdb({table, filters}: {table: Dataset; filters: Filter[]}) {
  const query = useMemo(() => pinnedDuckdbSql(table,filters), [table,filters]);
  return <CopyDuckdbSql sql={query}
    title="All matching rows and columns in this release, before sorting or paging"/>;
}