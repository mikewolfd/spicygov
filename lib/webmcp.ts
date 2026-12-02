"use client";
import { useEffect, useRef } from "react";
import { validFilter } from "./filter-values";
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
};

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
 * Every browser explorer action is either wrapped as a WebMCP tool or
 * explicitly listed in `WEBMCP_UNEXPOSED_ACTIONS` with a reason; drift tests
 * compare this manifest against both the tools `buildExplorerTools` builds and
 * every compiled `PromptContract`.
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
  "explorer.cancel_scan":
    "Stopping an in-progress worker scan is a browser UI control, not an agent mutation.",
  "explorer.download_parquet":
    "Downloading raw Parquet files invokes browser file-save dialogs outside WebMCP.",
  "explorer.open_external_source":
    "Opening third-party publisher URLs leaves the SpicyGov explorer origin.",
  "ops.read_internal_catalog":
    "Local operations catalog metadata is dev-only and restricted to loopback /ops/.",
};

export const WEBMCP_EXPLORER_ACTIONS: readonly string[] = [
  ...Object.keys(WEBMCP_WRAPPED_ACTIONS),
  ...Object.keys(WEBMCP_UNEXPOSED_ACTIONS),
].sort();

export interface WebMcpSurfaceDrift {
  /** Registered tool names that are not declared in WEBMCP_WRAPPED_ACTIONS. */
  readonly undeclaredTools: string[];
  /** Manifest tool names missing from the registered tool set. */
  readonly missingTools: string[];
  /** Tool names registered more than once. */
  readonly duplicateTools: string[];
  /** Explorer actions missing from both WRAPPED and UNEXPOSED manifests. */
  readonly unknownActions: string[];
  /** Accounted manifest actions no longer present in the declared action set. */
  readonly missingActions: string[];
}

export function diffWebMcpSurface(
  registeredToolNames: Iterable<string>,
  declaredActions: Iterable<string> = WEBMCP_EXPLORER_ACTIONS,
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
  for (const action of declaredActions) {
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

/** Compile a PromptContract into prose, refusing undeclared tool names and missing args. */
export function renderPrompt(
  contract: PromptContract,
  args: Record<string, string> = {},
): string {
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
      .filter(([, value]) => !rendered.includes(value))
      .map(([key]) => key),
  };
}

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
      `Check available datasets with ${tool("read_explorer")}, then call ${tool("open_dataset")} for table "${table}". ` +
      `If ${tool("open_dataset")} returns an \`unknown_table\` error, pick an exact dataset id from \`suggestions\` or \`known_tables\` and retry once. ` +
      `If it returns \`{ status: "loading" }\`, tell the user the scan is still running and inspect progress with ${tool("read_explorer")}.`,
  },
  {
    name: "filter_dataset_records",
    title: "Filter a published dataset by exact field values",
    description:
      "Guide an agent to apply exact-value filters and self-correct unknown column names from structured suggestions.",
    args: {
      table: { description: "Published dataset identifier", minLength: 1 },
      column: { description: "Exact column name to filter", minLength: 1 },
      value: { description: "Exact string value to match", minLength: 1 },
    },
    tools: ["read_explorer", "open_dataset"],
    text: ({ table, column, value }, tool) =>
      `Call ${tool("open_dataset")} with table "${table}" and filter { column: "${column}", value: "${value}" }. ` +
      `If ${tool("open_dataset")} returns \`invalid_filter_column\`, use the exact column name from \`suggestions\` or \`available_columns\` and retry once instead of guessing. ` +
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
      kind: "invalid_filters";
      table: string;
      available_columns: string[];
      hint: string;
    }
  | {
      error: string;
      kind: "invalid_filter";
      table: string;
      invalid_filters: Array<{
        index: number;
        reason: string;
        column?: string;
        suggestions?: string[];
      }>;
      available_columns: string[];
      hint: string;
    }
  | {
      error: string;
      kind: "invalid_filter_column";
      table: string;
      invalid_columns: Array<{ column: string; suggestions: string[] }>;
      suggestions: string[];
      available_columns: string[];
      hint: string;
    };

export interface BuildExplorerToolsOptions {
  catalog: Dataset[];
  getState: () => ExplorerToolState;
  open: (id: string, filters: Filter[]) => void;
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

  const read = () => {
    const state = getState();
    return JSON.parse(
      JSON.stringify(
        {
          ...state,
          rows: state.rows.slice(0, 5),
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
        "Read the visible dataset, filters, sort order, loading state, first five visible records, and available datasets.",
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
        `Open a published dataset with optional exact-value filters in the explorer. ` +
        `Returns loaded records, { status: "loading" } after 20 seconds, or a structured error with nearest-match suggestions (use ${readName} to list all datasets).`,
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
                  maxItems: 8,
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

        const columnNames = dataset.columns.map((c) => c.name);
        const columnSet = new Set(columnNames);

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

        const invalidFilters: Array<{
          index: number;
          reason: string;
          column?: string;
          suggestions?: string[];
        }> = [];
        const invalidColumns: Array<{ column: string; suggestions: string[] }> = [];
        const normalizedFilters: Filter[] = [];

        const allowedFilterKeys = ["column", "value", "values"];
        for (let index = 0; index < filters.length; index++) {
          const candidate = filters[index];
          const extraFilterKeys =
            candidate && typeof candidate === "object" && !Array.isArray(candidate)
              ? Object.keys(candidate as Record<string, unknown>).filter(
                  (k) => !allowedFilterKeys.includes(k),
                )
              : [];
          if (!validFilter(candidate) || extraFilterKeys.length > 0) {
            const rawColumn =
              candidate &&
              typeof candidate === "object" &&
              typeof (candidate as { column?: unknown }).column === "string"
                ? (candidate as { column: string }).column
                : undefined;
            const colSuggestions =
              rawColumn && !columnSet.has(rawColumn)
                ? nearestNames(rawColumn, columnNames, 5)
                : undefined;
            invalidFilters.push({
              index,
              reason:
                extraFilterKeys.length > 0
                  ? `Unexpected filter field${extraFilterKeys.length > 1 ? "s" : ""}: ${extraFilterKeys.map((k) => `"${k}"`).join(", ")} (allowed: column, value, values).`
                  : "Filter must be an object with string `column`, string `value`, and optional `values` (1–8 strings).",
              ...(rawColumn !== undefined ? { column: rawColumn } : {}),
              ...(colSuggestions?.length ? { suggestions: colSuggestions } : {}),
            });
            continue;
          }
          if (!columnSet.has(candidate.column)) {
            invalidColumns.push({
              column: candidate.column,
              suggestions: nearestNames(candidate.column, columnNames, 5),
            });
            continue;
          }
          normalizedFilters.push({
            column: candidate.column,
            value: candidate.value,
            ...(candidate.values !== undefined
              ? { values: [...candidate.values] }
              : {}),
          });
        }

        if (invalidFilters.length > 0) {
          const err: OpenDatasetToolError = {
            error: `Invalid filter definition for dataset "${dataset.id}".`,
            kind: "invalid_filter",
            table: dataset.id,
            invalid_filters: invalidFilters,
            available_columns: columnNames,
            hint: `Provide each filter as { column, value } with string values and an exact column from \`available_columns\`, then retry ${openName}.`,
          };
          return err;
        }

        if (invalidColumns.length > 0) {
          const flatSuggestions = [
            ...new Set(invalidColumns.flatMap((entry) => entry.suggestions)),
          ];
          const summary = invalidColumns
            .map((entry) =>
              entry.suggestions.length
                ? `"${entry.column}" (closest: ${entry.suggestions.join(", ")})`
                : `"${entry.column}"`,
            )
            .join("; ");
          const err: OpenDatasetToolError = {
            error: `Unknown filter column${invalidColumns.length > 1 ? "s" : ""} for dataset "${dataset.id}": ${summary}.`,
            kind: "invalid_filter_column",
            table: dataset.id,
            invalid_columns: invalidColumns,
            suggestions: flatSuggestions,
            available_columns: columnNames,
            hint: flatSuggestions.length
              ? `Retry ${openName} with exact column names from \`suggestions\` or \`available_columns\`.`
              : `Choose an exact column name from \`available_columns\` and retry ${openName}.`,
          };
          return err;
        }

        open(dataset.id, normalizedFilters);
        for (let i = 0; i < maxPollAttempts; i++) {
          await new Promise((r) => setTimeout(r, pollIntervalMs));
          const s = getState();
          if (
            s.id === dataset.id &&
            JSON.stringify(s.filters) === JSON.stringify(normalizedFilters) &&
            !s.busy
          ) {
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
  open: (id: string, filters: Filter[]) => void,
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
