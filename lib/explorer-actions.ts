/**
 * Independent inventory of real Explorer interactive commands across
 * `app/page.tsx` and the dev-only operations entry (`vite.ops.config.mjs`).
 *
 * Kept separate from `lib/webmcp.ts` so surface-drift checks compare the
 * WebMCP manifest against actual Explorer actions rather than against a
 * list derived from the manifest itself.
 */
export const EXPLORER_COMMANDS = {
  "explorer.read_state": {
    source: "app/page.tsx",
    symbol: "useExplorerTools",
    summary: "Read current table, filters, sort order, loading status, sample rows, and catalog.",
  },
  "explorer.open_dataset": {
    source: "app/page.tsx",
    symbol: "function choose(",
    summary: "Open a published dataset with optional exact-value filters.",
  },
  "explorer.sort_column": {
    source: "app/page.tsx",
    symbol: "function sortBy(",
    summary: "Cycle ascending, descending, and original column sort order.",
  },
  "explorer.open_record": {
    source: "app/page.tsx",
    symbol: "function openRecord(",
    summary: "Open the record detail drawer and fetch remaining row columns.",
  },
  "explorer.follow_connection": {
    source: "app/page.tsx",
    symbol: "function follow(",
    summary: "Navigate from a row along a declared scalar table join.",
  },
  "explorer.browse_connection": {
    source: "app/page.tsx",
    symbol: "function browse(",
    summary: "Navigate from a row along an array/source-navigation recipe or shared field.",
  },
  "explorer.cancel_scan": {
    source: "app/page.tsx",
    symbol: "function cancel(",
    summary: "Stop an active Parquet worker scan.",
  },
  "explorer.download_parquet": {
    source: "app/page.tsx",
    symbol: "Download",
    summary: "Download published Parquet member files.",
  },
  "explorer.open_external_source": {
    source: "app/page.tsx",
    symbol: "ExternalLink",
    summary: "Open third-party publisher URLs in a new browser tab.",
  },
  "ops.read_internal_catalog": {
    source: "vite.ops.config.mjs",
    symbol: "SPICY_CATALOG_INTERNAL_DIR",
    summary: "Dev-only loopback operations view for internal catalog artifacts.",
  },
} as const;

export type ExplorerCommandId = keyof typeof EXPLORER_COMMANDS;

export const EXPLORER_COMMAND_IDS: readonly ExplorerCommandId[] = (
  Object.keys(EXPLORER_COMMANDS) as ExplorerCommandId[]
).sort();
