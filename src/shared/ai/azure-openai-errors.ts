import { APIConnectionError, APIError } from "openai";
import { TransientError, UpstreamError } from "../errors.ts";

// Shared by the Azure OpenAI adapters, so 429/5xx mean the same thing for embedding and chat.
// Messages name the status only: SDK messages can echo request details.
export function toAppError(error: unknown): Error {
  if (error instanceof APIConnectionError) {
    return new TransientError("Azure OpenAI unreachable", { cause: error });
  }
  if (error instanceof APIError && error.status !== undefined) {
    if (error.status === 429 || error.status >= 500) {
      const retryAfterMs = retryAfterOf(error.headers);
      return new TransientError(`Azure OpenAI answered ${error.status}`, {
        cause: error,
        ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
      });
    }
    return new UpstreamError(`Azure OpenAI answered ${error.status}`, { cause: error });
  }
  return error instanceof Error ? error : new UpstreamError("Azure OpenAI call failed");
}

function retryAfterOf(headers: Headers | undefined): number | undefined {
  const ms = Number(headers?.get("retry-after-ms"));
  if (Number.isFinite(ms) && ms > 0) return ms;
  const value = headers?.get("retry-after");
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return seconds * 1000;
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}
