import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { RateLimiter, withRetry } from "./limiter.js";
import { McpToolError, type ToolCallResult, type ToolCaller } from "./types.js";

export interface McpHttpOptions {
  serverId: string;
  url: string;
  /** Extra HTTP headers, e.g. Authorization for servers that need it. Server-side only. */
  headers?: Record<string, string>;
  timeoutMs?: number;
  retries?: number;
  limiter?: RateLimiter;
  clientName?: string;
}

/**
 * Calls tools on a remote MCP server over Streamable HTTP, from the application's own backend.
 * Connects lazily, reconnects after transport failures, throttles and retries transient errors.
 */
export class McpHttpToolCaller implements ToolCaller {
  readonly serverId: string;
  private client: Client | null = null;
  private connecting: Promise<Client> | null = null;
  private readonly limiter: RateLimiter;

  constructor(private readonly opts: McpHttpOptions) {
    this.serverId = opts.serverId;
    this.limiter = opts.limiter ?? new RateLimiter(3, 2);
  }

  private async connect(): Promise<Client> {
    if (this.client) return this.client;
    if (!this.connecting) {
      this.connecting = (async () => {
        const transport = new StreamableHTTPClientTransport(new URL(this.opts.url), {
          requestInit: this.opts.headers ? { headers: this.opts.headers } : undefined,
        });
        const client = new Client({ name: this.opts.clientName ?? "findeependence-portal", version: "0.1.0" });
        await client.connect(transport);
        this.client = client;
        return client;
      })().finally(() => {
        this.connecting = null;
      });
    }
    return this.connecting;
  }

  private async reset(): Promise<void> {
    const c = this.client;
    this.client = null;
    if (c) await c.close().catch(() => undefined);
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<ToolCallResult> {
    return this.limiter.schedule(() =>
      withRetry(
        async () => {
          let client: Client;
          try {
            client = await this.connect();
          } catch (err) {
            throw new McpToolError(this.serverId, name, `connect failed: ${(err as Error).message}`, true);
          }
          try {
            const res = await client.callTool({ name, arguments: args }, undefined, {
              timeout: this.opts.timeoutMs ?? 30_000,
            });
            const content = Array.isArray(res.content) ? res.content : [];
            const text = content
              .filter((c): c is { type: "text"; text: string } => (c as { type?: string }).type === "text")
              .map((c) => c.text)
              .join("\n");
            return { text, isError: res.isError === true };
          } catch (err) {
            await this.reset();
            throw new McpToolError(this.serverId, name, (err as Error).message, true);
          }
        },
        {
          retries: this.opts.retries ?? 3,
          baseDelayMs: 500,
          maxDelayMs: 8_000,
          isRetryable: (e) => e instanceof McpToolError && e.retryable,
        },
      ),
    );
  }

  async close(): Promise<void> {
    await this.reset();
  }
}
