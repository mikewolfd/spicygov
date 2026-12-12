/**
 * Independent closed-world inventory of real Explorer interactive data, view,
 * and navigation commands across `app/page.tsx` and the dev-only operations
 * entry (`vite.ops.config.mjs`).
 *
 * Scope: every named state/navigation/scan command function inside `Explorer`
 * (excluding internal lifecycle helpers `navigate`, `stopLookup`,
 * `clearMarkLocation`), plus the WebMCP state reader, file download link,
 * third-party external links, and dev-only internal catalog view.
 *
 * Kept separate from `lib/webmcp.ts` so surface-drift checks compare the
 * WebMCP manifest against real Explorer commands discovered from source.
 */
export const EXPLORER_COMMANDS = {
  "explorer.read_state": {
    source: "app/page.tsx",
    symbol: "useExplorerTools",
    summary: "Read current table, filters, sort order, loading/completion status, sample rows, and catalog.",
  },
  "explorer.open_dataset": {
    source: "app/page.tsx",
    symbol: "function choose(",
    summary: "Open a published dataset with optional exact-value filters.",
  },
  "explorer.open_profile": {
    source: "app/page.tsx",
    symbol: "function openProfile(",
    summary: "Follow a profile link or a reviewed group of records from search or an identifier.",
  },
  "explorer.stop_profile_lookup": {
    source: "app/page.tsx",
    symbol: "function stopProfileLookup(",
    summary: "Stop checking a profile identity without declaring a missing record.",
  },
  "explorer.switch_view": {
    source: "app/page.tsx",
    symbol: "function switchView(",
    summary: "Switch between the Records, Connections, and About the data tabs.",
  },
  "explorer.apply_filter": {
    source: "app/page.tsx",
    symbol: "function applyFilter(",
    summary: "Add or replace an exact-value column filter from the filter popover.",
  },
  "explorer.remove_filter": {
    source: "app/page.tsx",
    symbol: "function removeFilter(",
    summary: "Remove a single active filter chip from the current query.",
  },
  "explorer.clear_filters": {
    source: "app/page.tsx",
    symbol: "function clearFilters(",
    summary: "Clear all active filters and source connections to inspect all records.",
  },
  "explorer.toggle_columns": {
    source: "app/page.tsx",
    symbol: "function toggleColumn(",
    summary: "Show or hide individual fields in the visible table columns.",
  },
  "explorer.sort_column": {
    source: "app/page.tsx",
    symbol: "function sortBy(",
    summary: "Cycle ascending, descending, and original column sort order.",
  },
  "explorer.clear_sort": {
    source: "app/page.tsx",
    symbol: "function clearSort(",
    summary: "Restore the default publication row order by clearing active sorting.",
  },
  "explorer.paginate_previous": {
    source: "app/page.tsx",
    symbol: "function previousPage(",
    summary: "Step back to the previous page of scanned records.",
  },
  "explorer.paginate_next": {
    source: "app/page.tsx",
    symbol: "function nextPage(",
    summary: "Advance to the next page or continue scanning bounded matches.",
  },
  "explorer.open_record": {
    source: "app/page.tsx",
    symbol: "function openRecord(",
    summary: "Open the record detail drawer and fetch remaining row columns.",
  },
  "explorer.lookup_exact_record": {
    source: "app/page.tsx",
    symbol: "function findRecord(",
    summary: "Run or resume an exact complete-identity lookup for a direct record link.",
  },
  "explorer.exit_record_detail": {
    source: "app/page.tsx",
    symbol: "function showRelatedRecords(",
    summary: "Leave exact single-record detail view to browse matching records in the table.",
  },
  "explorer.close_record_drawer": {
    source: "app/page.tsx",
    symbol: "function closeRecordDrawer(",
    summary: "Close the record detail drawer, stop record workers, and return or clear active marks.",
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
  "explorer.retry_scan": {
    source: "app/page.tsx",
    symbol: "function retryRead(",
    summary: "Restart the current Parquet scan or reload catalog metadata after an error.",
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

/** Internal non-command helper declarations inside `Explorer` in `app/page.tsx`. */
export const EXPLORER_INTERNAL_HELPERS: ReadonlySet<string> = new Set([
  "navigate",
  "stopLookup",
  "clearMarkLocation",
  "restartListScan",
]);
