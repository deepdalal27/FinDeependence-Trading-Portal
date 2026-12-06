import type { ToolCallResult, ToolCaller } from "../mcp/types.js";

type Handler = (args: Record<string, unknown>) => unknown;

/** Test double: answers tool calls from handlers and records every call. */
export class FakeToolCaller implements ToolCaller {
  readonly calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  constructor(
    readonly serverId: string,
    private readonly handlers: Record<string, Handler>,
  ) {}
  async callTool(name: string, args: Record<string, unknown>): Promise<ToolCallResult> {
    this.calls.push({ name, args });
    const h = this.handlers[name];
    if (!h) return { text: `unknown tool ${name}`, isError: true };
    const out = h(args);
    return { text: typeof out === "string" ? out : JSON.stringify(out), isError: false };
  }
}
