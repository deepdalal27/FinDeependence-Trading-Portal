import type { z } from "zod";
import { ProviderResponseError, type ToolCallResult } from "./types.js";

/** Parses a tool's JSON text payload, rejecting tool errors and `{error: ...}` bodies, then validates its shape. */
export function parseToolJson<S extends z.ZodType>(tool: string, res: ToolCallResult, schema: S): z.infer<S> {
  if (res.isError) throw new ProviderResponseError(tool, `tool error: ${res.text.slice(0, 300)}`);
  let body: unknown;
  try {
    body = JSON.parse(res.text);
  } catch {
    throw new ProviderResponseError(tool, `non-JSON response: ${res.text.slice(0, 200)}`);
  }
  if (body && typeof body === "object" && "error" in body && (body as { error: unknown }).error) {
    throw new ProviderResponseError(tool, `server error: ${String((body as { error: unknown }).error)}`, body);
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new ProviderResponseError(tool, `unexpected shape: ${parsed.error.message.slice(0, 500)}`, body);
  }
  return parsed.data;
}

/** Treats the exchange feeds' 0 / missing placeholders as "not published". */
export const positiveOrNull = (v: number | null | undefined): number | null =>
  v != null && Number.isFinite(v) && v > 0 ? v : null;
export const finiteOrNull = (v: number | null | undefined): number | null =>
  v != null && Number.isFinite(v) ? v : null;
