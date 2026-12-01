import type { Document } from "../shared/schemas/document.ts";

// Test double for the HTTP boundary: answers the BFF routes the way the server does, so the real
// hc client and every component above it run unchanged.

// A plain record rather than a Request: jsdom's FormData and File cannot be read back through
// Node's Request, so the body stays exactly what the client sent.
export type SentRequest = { method: string; path: string; query: URLSearchParams; body: unknown };

type Handler = (request: SentRequest) => Response | Promise<Response>;

export type FakeBff = {
  fetch: typeof fetch;
  on(method: string, path: string, handler: Handler): void;
  requests: SentRequest[];
};

export function createFakeBff(): FakeBff {
  const handlers = new Map<string, Handler>();
  const requests: SentRequest[] = [];
  return {
    requests,
    on(method, path, handler) {
      handlers.set(`${method} ${path}`, handler);
    },
    async fetch(input, init) {
      const url = new URL(String(input), "http://localhost");
      const request: SentRequest = {
        method: init?.method ?? "GET",
        path: url.pathname,
        query: url.searchParams,
        body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body,
      };
      requests.push(request);
      const handler = handlers.get(`${request.method} ${request.path}`);
      if (!handler) return jsonResponse(404, { error: { code: "not_found", message: "No route" } });
      return handler(request);
    },
  };
}

export function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

let sequence = 0;

// Synthetic Documents only (AGENTS.md: no real client data in fixtures).
export function aDocument(overrides: Partial<Document> & Pick<Document, "status">): Document {
  sequence += 1;
  const base = {
    id: sequence.toString(16).padStart(64, "0"),
    filename: `doc-${sequence}.pdf`,
    format: "pdf" as const,
    mimeType: "application/pdf",
    sizeBytes: 1024,
    embeddingModel: "test-embedding",
    uploadedAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  return { ...base, ...overrides } as Document;
}
