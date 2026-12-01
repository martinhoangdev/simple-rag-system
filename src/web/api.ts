import { hc } from "hono/client";
import type { AppType } from "../api/http/app.ts";
import { type AnswerRequest, answerResponseSchema } from "../shared/schemas/answer.ts";
import { errorBodySchema } from "../shared/schemas/error.ts";

// Rows per page (docs/specs/web-ui.md, decision 7).
export const PAGE_SIZE = 50;

// A failed BFF call, surfaced by TanStack Query to whatever renders the error.
export class ApiError extends Error {
  override readonly name = "ApiError";
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// SDK-style wrapper over the typed hc client: one function per BFF operation. The fetch is
// injected so tests replace only the network, not the client.
export function createApi(fetchImpl: typeof fetch) {
  const guardedFetch: typeof fetch = (input, init) =>
    fetchImpl(input, init).catch((error: unknown) => {
      // An abort is the caller's own decision, not a failure to report.
      if (error instanceof DOMException && error.name === "AbortError") throw error;
      throw new ApiError(0, "network_error", "Cannot reach the server");
    });
  const client = hc<AppType>("/", { fetch: guardedFetch });
  const documents = client.api.documents;

  return {
    async listDocuments(cursor?: string) {
      const limit = String(PAGE_SIZE);
      const res = await documents.$get({
        query: cursor === undefined ? { limit } : { limit, cursor },
      });
      if (!res.ok) throw await toApiError(res);
      return res.json();
    },
    async uploadDocuments(files: readonly File[]) {
      const res = await documents.$post({ form: { files: [...files] } });
      if (!res.ok) throw await toApiError(res);
      return res.json();
    },
    async deleteDocument(id: string) {
      const res = await documents[":id"].$delete({ param: { id } });
      if (!res.ok) throw await toApiError(res);
    },
    async deleteDocuments(ids: readonly string[]) {
      const res = await documents["bulk-delete"].$post({ json: { ids: [...ids] } });
      if (!res.ok) throw await toApiError(res);
      return res.json();
    },
    async flush() {
      const res = await documents.$delete({ json: { confirm: "flush" } });
      if (!res.ok) throw await toApiError(res);
    },
    async askQuestion(request: AnswerRequest) {
      const res = await client.api.answers.$post({ json: request });
      if (!res.ok) throw await toApiError(res);
      // The Answer carries model output; parse it rather than trust the route's static type.
      return answerResponseSchema.parse(await res.json());
    },
  };
}

export type Api = ReturnType<typeof createApi>;

async function toApiError(res: { status: number; text(): Promise<string> }): Promise<ApiError> {
  const body = errorBodySchema.safeParse(parseJson(await res.text()));
  if (body.success) return new ApiError(res.status, body.data.error.code, body.data.error.message);
  // A proxy or crash page, not the BFF: keep the status, never show the raw body.
  return new ApiError(res.status, "unexpected_response", `Server answered ${res.status}`);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
