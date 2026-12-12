"use client";
import { useEffect, useRef } from "react";
import {
  MAX_FILTER_VALUES,
  effectiveFilterValues,
  validFilter,
  validateFilterValue,
} from "./filter-values";
import type { Dataset, Filter, Row } from "./catalog";
import { recordDatasets } from "./catalog";
import type { RecordSort } from "./record-sort";

export type ExplorerToolState = {
  id: string;
  filters: Filter[];
  busy: boolean;
  error: string;
  rows: Row[];
  columns: string[];
  sort?: RecordSort;
  /** Whether the scan reached the end of the dataset (`false` when bounded/incomplete). */
  complete?: boolean;
  /** Separate catalog-reload error status, kept distinct from worker scan settlement. */
  catalogError?: string;
  /** Monotonic sequence ID of the latest active/requested list scan. */
  activeScanId?: number;
  /** Monotonic sequence ID of the worker scan that settled into `rows`/`error`/`complete`. */
  scanId?: number;
};

export interface ExplorerOpenLocation {
  id: string;
  filters: Filter[];
  cursor: number;
  view: string;
  sort?: RecordSort;
  connection?: unknown;
  detail?: boolean;
  bounded?: boolean;
}

/**
 * Create the `open_dataset` callback wired into Explorer.
 *
 * Allocates and returns a unique monotonic scan request ID for every call, and
 * when the requested `(id, filters)` matches the active first-page scan's
 * effect dependencies, explicitly restarts the scan (`restartScan`) instead of
 * only calling `navigate`.
 */
export function createExplorerOpenHandler(deps: {
  getLocation: () => ExplorerOpenLocation;
  allocateScanId: (id: string, filters: Filter[]) => number;
  navigate: (next: {
    id: string;
    filters: Filter[];
    cursor: 0;
    view: "records";
  }) => void;
  restartScan: () => void;
}): (id: string, filters: Filter[]) => number {
  return (id, filters) => {
    const requestedScanId = deps.allocateScanId(id, filters);
    const current = deps.getLocation();
    const sameScanDeps =
      current.id === id &&
      JSON.stringify(current.filters) === JSON.stringify(filters) &&
      current.cursor === 0 &&
      !current.sort &&
      !current.connection &&
      !current.detail && !current.bounded;
    if (!sameScanDeps || current.view !== "records") {
      deps.navigate({ id, filters, cursor: 0, view: "records" });
    }
    // Always advance the worker-only scan trigger so unchanged retries and
    // batched A -> B -> A calls reliably launch a fresh worker scan.
    deps.restartScan();
    return requestedScanId;
  };
}

export type WebMcpTool = {
  name: WebMcpToolName;
  description: string;
  inputSchema: object;
  annotations: { readOnlyHint: boolean; untrustedContentHint: boolean };
  execute: (input: unknown) => unknown;
};

export type WebMcpModelContext = {
  registerTool: (
    tool: WebMcpTool,
    options: { signal: AbortSignal },
  ) => void | Promise<void>;
};

/**
 * Closed-world manifest between SpicyGov explorer actions and WebMCP tools.
 * Every Explorer command in `lib/explorer-actions.ts` (`EXPLORER_COMMAND_IDS`)
 * must be accounted for either in `WEBMCP_WRAPPED_ACTIONS` or in
 * `WEBMCP_UNEXPOSED_ACTIONS` with an explicit rationale. Drift tests compare
 * this manifest against the independent `EXPLORER_COMMAND_IDS` census and the
 * real `app/page.tsx` command handlers.
 */
export const WEBMCP_WRAPPED_ACTIONS = {
  "explorer.read_state": "read_explorer",
  "explorer.open_dataset": "open_dataset",
} as const;

export type WebMcpToolName =
  (typeof WEBMCP_WRAPPED_ACTIONS)[keyof typeof WEBMCP_WRAPPED_ACTIONS];

export const WEBMCP_TOOL_NAMES: ReadonlySet<string> = new Set(
  Object.values(WEBMCP_WRAPPED_ACTIONS),
);

export const WEBMCP_UNEXPOSED_ACTIONS: Readonly<Record<string, string>> = {
  "explorer.open_profile":
    "Identifier search and profile navigation use the browser UI. Tools continue to request exact dataset filters.",
  "explorer.stop_profile_lookup":
    "Stopping a single profile lookup is independent of the dataset scan requested by a tool.",
  "explorer.switch_view":
    "Switching between Records, Connections, and About tabs is a presentation-only UI navigation control.",
  "explorer.apply_filter":
    "Interactive popover form submission mutates one filter chip; agents pass complete filter sets via open_dataset.",
  "explorer.remove_filter":
    "Removing one filter chip is a UI convenience; agents pass the desired filter array directly to open_dataset.",
  "explorer.clear_filters":
    "Clearing all UI filter chips is equivalent to calling open_dataset with an empty filters array.",
  "explorer.toggle_columns":
    "Showing or hiding visible table columns adjusts visual layout only and is kept UI-only.",
  "explorer.sort_column":
    "Cycling column sort direction is an interactive table-view toggle not exposed as a WebMCP mutation.",
  "explorer.clear_sort":
    "Clearing active table sorting restores default presentation order in the browser UI.",
  "explorer.paginate_previous":
    "Stepping backward across scanned UI pages is a local cursor control outside the two-tool WebMCP surface.",
  "explorer.paginate_next":
    "Stepping forward across scanned UI pages is a local cursor control outside the two-tool WebMCP surface.",
  "explorer.open_record":
    "Opening the record detail drawer loads full columns for visual inspection and stays UI-only.",
  "explorer.lookup_exact_record":
    "Running or resuming an exact complete-identity drawer lookup belongs to deep-linked record inspection in the UI.",
  "explorer.exit_record_detail":
    "Leaving single-record detail view to show related table rows is an interactive drawer transition.",
  "explorer.close_record_drawer":
    "Closing the record drawer cancels drawer workers and returns browser history or clears active highlights.",
  "explorer.follow_connection":
    "Following scalar record joins transitions browser history from a selected row in the UI.",
  "explorer.browse_connection":
    "Following array/source-navigation recipes or shared fields is driven from row evidence in the UI.",
  "explorer.cancel_scan":
    "Stopping an in-progress worker scan is a local browser UI control, not an agent mutation.",
  "explorer.retry_scan":
    "Manual UI retry/reload restarts the active scan; open_dataset handles same-query retries automatically.",
  "explorer.download_parquet":
    "Downloading raw Parquet files invokes browser file-save dialogs outside WebMCP.",
  "explorer.open_external_source":
    "Opening third-party publisher URLs leaves the SpicyGov explorer origin.",
  "ops.read_internal_catalog":
    "Local operations catalog metadata is dev-only and restricted to loopback /ops/.",
};

export interface WebMcpSurfaceDrift {
  /** Registered tool names that are not declared in WEBMCP_WRAPPED_ACTIONS. */
  readonly undeclaredTools: string[];
  /** Manifest tool names missing from the registered tool set. */
  readonly missingTools: string[];
  /** Tool names registered more than once. */
  readonly duplicateTools: string[];
  /** Independent Explorer commands missing from both WRAPPED and UNEXPOSED manifests. */
  readonly unknownActions: string[];
  /** Manifest actions no longer present in the independent Explorer command inventory. */
  readonly missingActions: string[];
}

/**
 * Compare registered WebMCP tools and an independently supplied Explorer action
 * inventory (e.g. `EXPLORER_COMMAND_IDS` from `lib/explorer-actions.ts`)
 * against the closed-world WebMCP surface manifest.
 */
export function diffWebMcpSurface(
  registeredToolNames: Iterable<string>,
  independentActions: Iterable<string>,
): WebMcpSurfaceDrift {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  const undeclared: string[] = [];

  for (const name of registeredToolNames) {
    if (seen.has(name)) {
      duplicates.add(name);
    } else {
      seen.add(name);
      if (!WEBMCP_TOOL_NAMES.has(name)) undeclared.push(name);
    }
  }

  const missingTools = [...WEBMCP_TOOL_NAMES]
    .filter((name) => !seen.has(name))
    .sort();

  const accountedActions = new Set([
    ...Object.keys(WEBMCP_WRAPPED_ACTIONS),
    ...Object.keys(WEBMCP_UNEXPOSED_ACTIONS),
  ]);
  const servedActions = new Set<string>();
  const unknownActions: string[] = [];
  for (const action of independentActions) {
    servedActions.add(action);
    if (!accountedActions.has(action)) unknownActions.push(action);
  }
  const missingActions = [...accountedActions]
    .filter((action) => !servedActions.has(action))
    .sort();

  return {
    undeclaredTools: undeclared.sort(),
    missingTools,
    duplicateTools: [...duplicates].sort(),
    unknownActions: unknownActions.sort(),
    missingActions,
  };
}

/** Returns a declared tool name and throws if a prompt or hint names an undeclared tool. */
export type ToolRef = (name: string) => string;

export interface PromptArgSpec {
  readonly description: string;
  readonly minLength?: number;
  readonly required?: boolean;
}

export interface PromptContract {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly args: Readonly<Record<string, PromptArgSpec>>;
  /** Every WebMCP tool this prompt instructs the agent to call. */
  readonly tools: readonly string[];
  readonly text: (args: Record<string, string>, tool: ToolRef) => string;
}

export interface PromptContractDrift {
  /** Declared tools that are not registered in the WebMCP manifest. */
  readonly unknownTools: string[];
  /** Declared tools that the rendered prompt text never invokes via `toolRef`. */
  readonly unusedTools: string[];
  /** Sample argument values that were not interpolated into the rendered prompt text. */
  readonly uninterpolatedArgs: string[];
}

export function toolRef(declared: readonly string[]): ToolRef {
  return (name: string) => {
    if (!declared.includes(name)) {
      throw new Error(
        `prompt text names the tool "${name}", which the prompt does not declare`,
      );
    }
    return name;
  };
}

function validatePromptArgs(
  contract: PromptContract,
  args: Record<string, string>,
): void {
  for (const [key, spec] of Object.entries(contract.args)) {
    const raw = args[key];
    const minLen = spec.minLength ?? 1;
    if (spec.required === false && raw === undefined) continue;
    if (typeof raw !== "string" || raw.trim().length < minLen) {
      throw new Error(
        `prompt "${contract.name}" requires argument "${key}" (minLength ${minLen})`,
      );
    }
  }
}

/**
 * Compile a `PromptContract` into prose.
 * Refuses BOTH declared tools absent from `registered` AND inline tool names
 * absent from `contract.tools`, plus missing/empty required arguments.
 */
export function renderPrompt(
  contract: PromptContract,
  args: Record<string, string> = {},
  registered: ReadonlySet<string> = WEBMCP_TOOL_NAMES,
): string {
  const unknown = contract.tools.filter((t) => !registered.has(t));
  if (unknown.length > 0) {
    throw new Error(
      `prompt "${contract.name}" declares unregistered tool(s): ${unknown.join(", ")}`,
    );
  }
  validatePromptArgs(contract, args);
  return contract.text(args, toolRef(contract.tools));
}

export function diffPromptContract(
  contract: PromptContract,
  sampleArgs: Record<string, string>,
  registered: ReadonlySet<string> = WEBMCP_TOOL_NAMES,
): PromptContractDrift {
  validatePromptArgs(contract, sampleArgs);
  const used = new Set<string>();
  const baseRef = toolRef(contract.tools);
  const trackedRef: ToolRef = (name) => {
    const resolved = baseRef(name);
    used.add(resolved);
    return resolved;
  };
  const rendered = contract.text(sampleArgs, trackedRef);
  return {
    unknownTools: contract.tools.filter((tool) => !registered.has(tool)),
    unusedTools: contract.tools.filter(
      (tool) => !used.has(tool) || !rendered.includes(tool),
    ),
    uninterpolatedArgs: Object.entries(sampleArgs)
      .filter(([, value]) => {
        const jsonEncoded = JSON.stringify(value);
        return !rendered.includes(value) && !rendered.includes(jsonEncoded);
      })
      .map(([key]) => key),
  };
}

/**
 * Internal compiled prompt definitions for browser/agent callers of SpicyGov's
 * WebMCP tools. Because WebMCP `ModelContext` exposes `registerTool` without a
 * separate prompt registration API, these contracts are held against
 * `WEBMCP_TOOL_NAMES` in drift tests and compiled via `renderPrompt`.
 */
export const WEBMCP_PROMPT_CONTRACTS: readonly PromptContract[] = [
  {
    name: "inspect_visible_explorer",
    title: "Inspect the currently visible explorer state",
    description:
      "Read the active dataset, filters, sort order, loading status, visible sample rows, and published dataset list.",
    args: {},
    tools: ["read_explorer"],
    text: (_args, tool) =>
      `Call ${tool("read_explorer")} to inspect the current table, active filters, sort order, loading state, first five visible rows, and available published datasets. ` +
      "Do not invent dataset IDs or column names before reading the catalog summary.",
  },
  {
    name: "browse_published_dataset",
    title: "Open a published dataset in the explorer",
    description:
      "Guide an agent to verify dataset availability and open a published table with self-correcting retries.",
    args: {
      table: { description: "Published dataset identifier", minLength: 1 },
    },
    tools: ["read_explorer", "open_dataset"],
    text: ({ table }, tool) =>
      `Check available datasets with ${tool("read_explorer")}, then call ${tool("open_dataset")} with ${JSON.stringify({ table })}. ` +
      `If ${tool("open_dataset")} returns an \`unknown_table\` error, pick an exact dataset id from \`suggestions\` or \`known_tables\` and retry once. ` +
      `If it returns \`{ status: "loading" }\` or \`reader_error\`, report that status instead of assuming empty rows, and inspect progress with ${tool("read_explorer")}.`,
  },
  {
    name: "filter_dataset_records",
    title: "Filter a published dataset by exact field values",
    description:
      "Guide an agent to apply exact-value filters and self-correct unknown column names or typed literals from structured suggestions.",
    args: {
      table: { description: "Published dataset identifier", minLength: 1 },
      column: { description: "Exact column name to filter", minLength: 1 },
      value: { description: "Exact string value to match", minLength: 1 },
    },
    tools: ["read_explorer", "open_dataset"],
    text: ({ table, column, value }, tool) =>
      `Call ${tool("open_dataset")} with ${JSON.stringify({ table, filters: [{ column, value }] })}. ` +
      `If ${tool("open_dataset")} returns \`invalid_filter_column\`, \`invalid_filter_value\`, or \`invalid_filters\`, correct every reported issue from \`suggestions\` and \`available_columns\` and retry once instead of guessing. ` +
      `Use ${tool("read_explorer")} to inspect the resulting rows and active sort order.`,
  },
];

function tokenizeIdentifier(raw: string): string[] {
  return raw
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function editDistance(a: string, b: string, maxDist: number): number {
  const lenA = a.length;
  const lenB = b.length;
  if (Math.abs(lenA - lenB) > maxDist) return maxDist + 1;
  if (lenA === 0) return lenB;
  if (lenB === 0) return lenA;

  let prev = new Array<number>(lenB + 1);
  let curr = new Array<number>(lenB + 1);
  for (let j = 0; j <= lenB; j++) prev[j] = j;

  for (let i = 1; i <= lenA; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= lenB; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const val = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
    const swap = prev;
    prev = curr;
    curr = swap;
  }
  return prev[lenB];
}

function similarityScore(needle: string, candidate: string): number {
  const needleLower = needle.trim().toLowerCase();
  const candLower = candidate.trim().toLowerCase();
  if (!needleLower || !candLower) return 0;
  if (needleLower === candLower) return 100;

  const needleTokens = new Set(tokenizeIdentifier(needle));
  const candTokens = tokenizeIdentifier(candidate);
  let score = 0;

  if (needleTokens.size > 0 && candTokens.length > 0) {
    let tokenPoints = 0;
    for (const token of candTokens) {
      if (needleTokens.has(token)) {
        tokenPoints += 2;
      } else if (
        [...needleTokens].some((t) => token.includes(t) || t.includes(token))
      ) {
        tokenPoints += 1;
      }
    }
    if (tokenPoints > 0) {
      score += tokenPoints / Math.sqrt(candTokens.length);
    }
  }

  const maxLen = Math.max(needleLower.length, candLower.length);
  const maxDist = Math.max(2, Math.floor(maxLen / 3));
  const dist = editDistance(needleLower, candLower, maxDist);
  if (dist <= maxDist) {
    score += 2 * (1 - dist / maxLen);
  }
  return score;
}

/** Token-overlap + bounded edit-distance nearest-match ranking for self-correcting tool errors. */
export function nearestNames(
  needle: string,
  haystack: Iterable<string>,
  limit = 5,
): string[] {
  const scored: Array<{ name: string; score: number }> = [];
  const seen = new Set<string>();
  for (const name of haystack) {
    if (seen.has(name)) continue;
    seen.add(name);
    const score = similarityScore(needle, name);
    if (score > 0) scored.push({ name, score });
  }
  return scored
    .sort((a, b) =>
      b.score !== a.score ? b.score - a.score : a.name.localeCompare(b.name),
    )
    .slice(0, limit)
    .map((entry) => entry.name);
}

/** Rank nearest published dataset IDs matching against both dataset `id` and human `label`. */
export function nearestDatasets(
  needle: string,
  catalog: readonly Dataset[],
  limit = 5,
): string[] {
  const recordIds = new Set(recordDatasets([...catalog]).map((t) => t.id));
  const scored: Array<{ id: string; score: number; primary: boolean }> = [];
  for (const dataset of catalog) {
    const score = Math.max(
      similarityScore(needle, dataset.id),
      similarityScore(needle, dataset.label) * 0.95,
    );
    if (score > 0) {
      scored.push({
        id: dataset.id,
        score,
        primary: recordIds.has(dataset.id),
      });
    }
  }
  return scored
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (a.primary !== b.primary) return a.primary ? -1 : 1;
      return a.id.localeCompare(b.id);
    })
    .slice(0, limit)
    .map((entry) => entry.id);
}

export interface InvalidFilterShapeIssue {
  index: number;
  reason: string;
  column?: string;
  suggestions?: string[];
}

export interface InvalidFilterColumnIssue {
  index: number;
  column: string;
  suggestions: string[];
}

export interface InvalidFilterValueIssue {
  index: number;
  column: string;
  type: string;
  invalid_values: string[];
  reason: string;
}

export type OpenDatasetToolError =
  | {
      error: string;
      kind: "invalid_input";
      unexpected_keys?: string[];
      suggestions?: string[];
      known_tables: string[];
      hint: string;
    }
  | {
      error: string;
      kind: "unknown_table";
      table: string;
      suggestions: string[];
      known_tables: string[];
      hint: string;
    }
  | {
      error: string;
      kind: "records_unavailable";
      table: string;
      hint: string;
    }
  | {
      error: string;
      kind: "invalid_filters" | "invalid_filter" | "invalid_filter_column" | "invalid_filter_value";
      table: string;
      invalid_filters?: InvalidFilterShapeIssue[];
      invalid_columns?: InvalidFilterColumnIssue[];
      invalid_values?: InvalidFilterValueIssue[];
      suggestions?: string[];
      available_columns: string[];
      hint: string;
    }
  | {
      error: string;
      kind: "reader_error";
      table: string;
      filters: Filter[];
      state: unknown;
      hint: string;
    }
  | {
      error: string;
      kind: "superseded";
      table: string;
      filters: Filter[];
      state: unknown;
      hint: string;
    };

export interface BuildExplorerToolsOptions {
  catalog: Dataset[];
  getState: () => ExplorerToolState;
  open: (id: string, filters: Filter[]) => number | void;
  pollIntervalMs?: number;
  maxPollAttempts?: number;
}

/**
 * Construct the closed-world SpicyGov WebMCP tool set (`read_explorer`,
 * `open_dataset`). Tool names in descriptions and self-correcting error hints
 * are compiled through `toolRef` against `WEBMCP_TOOL_NAMES`.
 */
export function buildExplorerTools({
  catalog,
  getState,
  open,
  pollIntervalMs = 200,
  maxPollAttempts = 100,
}: BuildExplorerToolsOptions): WebMcpTool[] {
  const surfaceTool = toolRef([...WEBMCP_TOOL_NAMES]);
  const readName = surfaceTool("read_explorer") as "read_explorer";
  const openName = surfaceTool("open_dataset") as "open_dataset";
  let latestToolScanId = 0;

  const read = () => {
    const {
      scanId: _scanId,
      activeScanId: _activeScanId,
      ...publicState
    } = getState();
    return JSON.parse(
      JSON.stringify(
        {
          ...publicState,
          rows: publicState.rows.slice(0, 5),
          datasets: recordDatasets(catalog).map((t) => ({
            id: t.id,
            label: t.label,
            rows: t.rows,
          })),
        },
        (_, v) => (typeof v === "bigint" ? v.toString() : v),
      ),
    );
  };

  const knownTableSample = () => {
    const primary = recordDatasets(catalog).map((t) => t.id);
    return (primary.length ? primary : catalog.map((t) => t.id)).slice(0, 12);
  };

  return [
    {
      name: readName,
      description:
        "Read the visible dataset, filters, sort order, loading and scan-completion state (`complete`), first five visible records, and available datasets.",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      execute: read,
    },
    {
      name: openName,
      description:
        `Open a published dataset with optional exact-value filters on scalar columns (VARCHAR, integer, DATE, TIMESTAMP, BOOLEAN, FLOAT/DOUBLE; DECIMAL and structured/list columns are not exact-filterable; when \`values\` is set it supplies the effective literal list). ` +
        `Returns loaded records with \`complete\` indicating whether the scan reached the end of the dataset, { status: "loading" } after 20 seconds, or a structured error with nearest-match suggestions (use ${readName} to list all datasets).`,
      inputSchema: {
        type: "object",
        properties: {
          table: { type: "string" },
          filters: {
            type: "array",
            items: {
              type: "object",
              properties: {
                column: { type: "string" },
                value: { type: "string" },
                values: {
                  type: "array",
                  items: { type: "string" },
                  minItems: 1,
                  maxItems: MAX_FILTER_VALUES,
                },
              },
              required: ["column", "value"],
              additionalProperties: false,
            },
          },
        },
        required: ["table"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, untrustedContentHint: true },
      execute: async (input) => {
        if (!input || typeof input !== "object" || Array.isArray(input)) {
          const err: OpenDatasetToolError = {
            error: "Expected an object with a published `table` id and optional `filters` array.",
            kind: "invalid_input",
            known_tables: knownTableSample(),
            hint: `Call ${readName} to inspect available dataset IDs, then retry ${openName} with { table, filters }.`,
          };
          return err;
        }

        const allowedInputKeys = ["table", "filters"];
        const unexpectedKeys = Object.keys(input as Record<string, unknown>).filter(
          (k) => !allowedInputKeys.includes(k),
        );
        if (unexpectedKeys.length > 0) {
          const keySuggestions = [
            ...new Set(
              unexpectedKeys.flatMap((k) => nearestNames(k, allowedInputKeys, 2)),
            ),
          ];
          const err: OpenDatasetToolError = {
            error: `Unexpected parameter${unexpectedKeys.length > 1 ? "s" : ""} for ${openName}: ${unexpectedKeys.map((k) => `"${k}"`).join(", ")}.`,
            kind: "invalid_input",
            unexpected_keys: unexpectedKeys,
            ...(keySuggestions.length ? { suggestions: keySuggestions } : {}),
            known_tables: knownTableSample(),
            hint: `Only \`table\` and optional \`filters\` are accepted by ${openName}; retry with exact parameter names.`,
          };
          return err;
        }

        const { table, filters = [] } = input as {
          table: unknown;
          filters: unknown;
        };

        if (typeof table !== "string" || !table.trim()) {
          const err: OpenDatasetToolError = {
            error: "Expected a non-empty string `table` id.",
            kind: "invalid_input",
            known_tables: knownTableSample(),
            hint: `Call ${readName} to list published dataset IDs, then retry ${openName} with an exact \`table\` id.`,
          };
          return err;
        }

        const dataset = catalog.find((t) => t.id === table);
        if (!dataset) {
          const suggestions = nearestDatasets(table, catalog, 5);
          const err: OpenDatasetToolError = {
            error:
              `Unknown published dataset "${table}"` +
              (suggestions.length
                ? `; closest datasets: ${suggestions.join(", ")}.`
                : "."),
            kind: "unknown_table",
            table,
            suggestions,
            known_tables: knownTableSample(),
            hint: suggestions.length
              ? `Retry ${openName} using an exact dataset id from \`suggestions\` (${suggestions.join(", ")}), or call ${readName} for the full list.`
              : `Call ${readName} to list available published dataset IDs, then retry ${openName} with an exact \`table\` id.`,
          };
          return err;
        }

        if (dataset.recordsAvailable === false) {
          const err: OpenDatasetToolError = {
            error: `Records are currently unavailable for dataset "${dataset.id}" until its schema metadata matches the publication.`,
            kind: "records_unavailable",
            table: dataset.id,
            hint: `Inform the user that "${dataset.id}" is download-only right now, or choose another dataset via ${readName}.`,
          };
          return err;
        }

        const columnNames = dataset.columns.map((c) => c.name);
        const columnTypes = new Map(dataset.columns.map((c) => [c.name, c.type]));

        if (!Array.isArray(filters)) {
          const err: OpenDatasetToolError = {
            error: "`filters` must be an array of { column, value, values? } filter objects.",
            kind: "invalid_filters",
            table: dataset.id,
            available_columns: columnNames,
            hint: `Pass \`filters\` as an array (or omit it) and retry ${openName}.`,
          };
          return err;
        }

        const invalidFilters: InvalidFilterShapeIssue[] = [];
        const invalidColumns: InvalidFilterColumnIssue[] = [];
        const invalidValues: InvalidFilterValueIssue[] = [];
        const normalizedFilters: Filter[] = [];
        const allowedFilterKeys = ["column", "value", "values"];

        for (let index = 0; index < filters.length; index++) {
          const candidate = filters[index];
          const isObj = Boolean(
            candidate && typeof candidate === "object" && !Array.isArray(candidate),
          );
          const rec = isObj ? (candidate as Record<string, unknown>) : undefined;
          const extraFilterKeys = rec
            ? Object.keys(rec).filter((k) => !allowedFilterKeys.includes(k))
            : [];
          const shapeValid = validFilter(candidate);
          let hasFilterIssue = false;
          const rawColumn =
            rec && typeof rec.column === "string" ? rec.column : undefined;

          if (!shapeValid || extraFilterKeys.length > 0) {
            hasFilterIssue = true;
            const colSuggestions =
              !shapeValid && rawColumn && !columnTypes.has(rawColumn)
                ? nearestNames(rawColumn, columnNames, 5)
                : undefined;
            invalidFilters.push({
              index,
              reason:
                extraFilterKeys.length > 0
                  ? `Unexpected filter field${extraFilterKeys.length > 1 ? "s" : ""}: ${extraFilterKeys.map((k) => `"${k}"`).join(", ")} (allowed: column, value, values).`
                  : `Filter must be an object with string \`column\`, string \`value\`, and optional \`values\` (1–${MAX_FILTER_VALUES} strings).`,
              ...(rawColumn !== undefined ? { column: rawColumn } : {}),
              ...(colSuggestions?.length ? { suggestions: colSuggestions } : {}),
            });
          }

          if (rawColumn === undefined) {
            continue;
          }

          const colType = columnTypes.get(rawColumn);
          if (colType === undefined) {
            // Avoid double-reporting an unknown column when `!shapeValid` already reported suggestions on invalidFilters.
            if (shapeValid) {
              invalidColumns.push({
                index,
                column: rawColumn,
                suggestions: nearestNames(rawColumn, columnNames, 5),
              });
            }
            continue;
          }

          // Determine independently readable effective literals even when another field failed shape validation,
          // enforcing MAX_FILTER_VALUES BEFORE scanning so oversized malformed arrays fail in O(1).
          let readableValues: string[] = [];
          if (shapeValid) {
            readableValues = effectiveFilterValues(candidate);
          } else if (rec) {
            if (Array.isArray(rec.values)) {
              if (rec.values.length <= MAX_FILTER_VALUES) {
                readableValues = rec.values.filter(
                  (v): v is string => typeof v === "string",
                );
              }
            } else if (rec.values === undefined && typeof rec.value === "string") {
              readableValues = [rec.value];
            }
          }

          const badLiterals = new Set<string>();
          let firstReason = "";
          for (const literal of readableValues) {
            const check = validateFilterValue(literal, colType);
            if (!check.ok) {
              badLiterals.add(literal);
              if (!firstReason) firstReason = check.reason;
            }
          }
          if (badLiterals.size > 0) {
            invalidValues.push({
              index,
              column: rawColumn,
              type: colType,
              invalid_values: [...badLiterals],
              reason: firstReason,
            });
            continue;
          }

          if (!hasFilterIssue && shapeValid) {
            normalizedFilters.push({
              column: candidate.column,
              value: candidate.value,
              ...(candidate.values !== undefined
                ? { values: [...candidate.values] }
                : {}),
            });
          }
        }

        const issueGroups =
          (invalidFilters.length > 0 ? 1 : 0) +
          (invalidColumns.length > 0 ? 1 : 0) +
          (invalidValues.length > 0 ? 1 : 0);

        if (issueGroups > 0) {
          const flatSuggestions = [
            ...new Set([
              ...invalidColumns.flatMap((entry) => entry.suggestions),
              ...invalidFilters.flatMap((entry) => entry.suggestions ?? []),
            ]),
          ];
          const kind: OpenDatasetToolError["kind"] =
            issueGroups > 1
              ? "invalid_filters"
              : invalidColumns.length > 0
                ? "invalid_filter_column"
                : invalidValues.length > 0
                  ? "invalid_filter_value"
                  : "invalid_filter";

          const parts: string[] = [];
          if (invalidFilters.length > 0) {
            parts.push(`${invalidFilters.length} malformed filter${invalidFilters.length > 1 ? "s" : ""}`);
          }
          if (invalidColumns.length > 0) {
            const colSummary = invalidColumns
              .map((entry) =>
                entry.suggestions.length
                  ? `"${entry.column}" (closest: ${entry.suggestions.join(", ")})`
                  : `"${entry.column}"`,
              )
              .join("; ");
            parts.push(`unknown column${invalidColumns.length > 1 ? "s" : ""}: ${colSummary}`);
          }
          if (invalidValues.length > 0) {
            const valSummary = invalidValues
              .map((entry) => `"${entry.column}" (${entry.type}): ${entry.reason}`)
              .join("; ");
            parts.push(`invalid filter value${invalidValues.length > 1 ? "s" : ""}: ${valSummary}`);
          }

          const err: OpenDatasetToolError = {
            error: `Invalid filters for dataset "${dataset.id}": ${parts.join("; ")}.`,
            kind,
            table: dataset.id,
            ...(invalidFilters.length > 0 ? { invalid_filters: invalidFilters } : {}),
            ...(invalidColumns.length > 0 ? { invalid_columns: invalidColumns } : {}),
            ...(invalidValues.length > 0 ? { invalid_values: invalidValues } : {}),
            ...(flatSuggestions.length > 0 ? { suggestions: flatSuggestions } : {}),
            available_columns: columnNames,
            hint:
              kind === "invalid_filter_value"
                ? `Fix the typed filter value(s) to match each column's declared type and retry ${openName}.`
                : flatSuggestions.length > 0
                  ? `Fix all reported filter issues using exact column names from \`suggestions\` or \`available_columns\` and retry ${openName}.`
                  : `Fix all reported filter issues using \`available_columns\` and retry ${openName}.`,
          };
          return err;
        }

        const priorScanId = getState().scanId;
        const returnedScanId = open(dataset.id, normalizedFilters);
        const requestedScanId =
          typeof returnedScanId === "number" && Number.isSafeInteger(returnedScanId)
            ? returnedScanId
            : undefined;
        if (requestedScanId !== undefined && requestedScanId > latestToolScanId) {
          latestToolScanId = requestedScanId;
        }
        for (let i = 0; i < maxPollAttempts; i++) {
          await new Promise((r) => setTimeout(r, pollIntervalMs));
          const s = getState();
          const superseded =
            requestedScanId !== undefined &&
            (latestToolScanId > requestedScanId ||
              (s.activeScanId !== undefined && s.activeScanId > requestedScanId) ||
              (s.scanId !== undefined && s.scanId > requestedScanId));
          if (superseded) {
            const err: OpenDatasetToolError = {
              error: `The requested scan for "${dataset.id}" was superseded by a newer Explorer action or tool call.`,
              kind: "superseded",
              table: dataset.id,
              filters: normalizedFilters,
              state: read(),
              hint: `Read the latest Explorer state via ${readName} or retry ${openName} if you still need this query.`,
            };
            return err;
          }
          const scanMatched =
            requestedScanId !== undefined
              ? s.scanId === requestedScanId
              : priorScanId === undefined ||
                (s.scanId !== undefined && s.scanId !== priorScanId);
          if (
            scanMatched &&
            s.id === dataset.id &&
            JSON.stringify(s.filters) === JSON.stringify(normalizedFilters) &&
            !s.busy
          ) {
            if (s.error) {
              const err: OpenDatasetToolError = {
                error: s.error,
                kind: "reader_error",
                table: dataset.id,
                filters: normalizedFilters,
                state: read(),
                hint: `The explorer reader failed while loading "${dataset.id}". Report this error to the user rather than treating the response as empty records, or retry ${openName} with adjusted filters.`,
              };
              return err;
            }
            return read();
          }
        }
        return { status: "loading", table: dataset.id };
      },
    },
  ];
}

export function registerExplorerTools(
  context: WebMcpModelContext,
  options: BuildExplorerToolsOptions,
): AbortController {
  const lifecycle = new AbortController();
  const tools = buildExplorerTools(options);
  for (const tool of tools) {
    try {
      void Promise.resolve(
        context.registerTool(tool, { signal: lifecycle.signal }),
      ).catch(() => {});
    } catch {}
  }
  return lifecycle;
}

export function useExplorerTools(
  catalog: Dataset[],
  state: ExplorerToolState,
  open: (id: string, filters: Filter[]) => number | void,
) {
  const current = useRef(state),
    action = useRef(open);
  current.current = state;
  action.current = open;
  useEffect(() => {
    const context = (
      document as Document & { modelContext?: WebMcpModelContext }
    ).modelContext;
    if (!context?.registerTool || !catalog.length) return;
    const lifecycle = registerExplorerTools(context, {
      catalog,
      getState: () => current.current,
      open: (id, filters) => action.current(id, filters),
    });
    return () => lifecycle.abort();
  }, [catalog]);
}
