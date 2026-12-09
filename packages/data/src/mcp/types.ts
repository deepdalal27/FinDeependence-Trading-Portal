/** Minimal boundary every MCP-backed provider depends on. Tests inject a fake; production uses McpHttpToolCaller. */
export interface ToolCallResult {
  /** Concatenated text content returned by the tool. */
  text: string;
  /** True when the server flagged the result as a tool error. */
  isError: boolean;
}

export interface ToolCaller {
  readonly serverId: string;
  callTool(name: string, args: Record<string, unknown>): Promise<ToolCallResult>;
  close?(): Promise<void>;
}

export class McpToolError extends Error {
  constructor(
    readonly serverId: string,
    readonly tool: string,
    message: string,
    readonly retryable: boolean,
    /** The HTTP status when the server answered with an error status (401: the access token was refused). */
    readonly status: number | null = null,
  ) {
    super(`[${serverId}.${tool}] ${message}`);
    this.name = "McpToolError";
  }
}

/** A tool answered, but with an error payload or a shape we do not recognise. Never retried. */
export class ProviderResponseError extends Error {
  constructor(
    readonly tool: string,
    message: string,
    readonly payload?: unknown,
  ) {
    super(`[${tool}] ${message}`);
    this.name = "ProviderResponseError";
  }
}
