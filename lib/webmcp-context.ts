// Current browsers expose WebMCP on document. Earlier implementations used navigator.
export type BrowserTool = {
  name: string;
  description: string;
  inputSchema: object;
  annotations: { readOnlyHint: boolean; untrustedContentHint: boolean };
  execute: (input: unknown, client?: { signal?: AbortSignal }) => unknown;
};

export type WebMcpModelContext = {
  registerTool: (tool: BrowserTool, options: { signal: AbortSignal }) => void | Promise<void>;
};

export function browserModelContext(): WebMcpModelContext | undefined {
  for (const host of [document, navigator]) {
    const context = (host as { modelContext?: WebMcpModelContext }).modelContext;
    if (typeof context?.registerTool === 'function') return context;
  }
}
