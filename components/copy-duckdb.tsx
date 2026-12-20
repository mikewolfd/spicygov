import { useMemo } from 'react';
import type { Dataset, Filter } from '../lib/catalog';
import { pinnedDuckdbSql } from '../lib/duckdb-query';
import { CopyButton } from './mcp-copy';

export function CopyDuckdb({table, filters}: {table: Dataset; filters: Filter[]}) {
  const query = useMemo(() => pinnedDuckdbSql(table,filters), [table,filters]);
  if (!query) return null;
  return <div className="copy-duckdb" title="All matching rows and columns in this release, before sorting or paging">
    <CopyButton key={query} value={query} text="Copy DuckDB SQL" copiedText="SQL copied"
      label="Copy pinned DuckDB httpfs SQL" showValueOnError/>
  </div>;
}
