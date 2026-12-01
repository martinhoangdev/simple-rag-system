import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApi } from "./api.ts";
import { ApiProvider } from "./api-provider.tsx";
import { App } from "./app.tsx";
import {
  aDocument,
  createFakeBff,
  type FakeBff,
  jsonResponse,
  type SentRequest,
} from "./fake-bff.ts";

let bff: FakeBff;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  bff = createFakeBff();
  bff.on("GET", "/api/documents", () => jsonResponse(200, { items: [], nextCursor: null }));
});

afterEach(() => {
  vi.useRealTimers();
});

function renderApp() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <ApiProvider api={createApi(bff.fetch)}>
        <App />
      </ApiProvider>
    </QueryClientProvider>,
  );
}

function user() {
  return userEvent.setup({ advanceTimers: vi.advanceTimersByTimeAsync });
}

async function findRow(filename: string): Promise<HTMLElement> {
  const cell = await screen.findByRole("cell", { name: filename });
  const row = cell.closest("tr");
  if (!row) throw new Error(`${filename} is not in a table row`);
  return row;
}

describe("App", () => {
  it("renders the header title", () => {
    renderApp();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("simple-rag-system");
  });
});

describe("view switch", () => {
  it("shows Documents as the current view and Ask as coming soon", async () => {
    renderApp();
    const header = screen.getByRole("banner");

    expect(within(header).getByRole("button", { name: "Documents" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    const ask = within(header).getByRole("button", { name: "Ask" });
    expect(ask).toHaveAttribute("aria-disabled", "true");

    await user().hover(ask);
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Coming soon");
  });
});

describe("document list", () => {
  it("labels every Document with its status in text", async () => {
    const items = [
      aDocument({
        filename: "ready.pdf",
        status: "ready",
        chunkCount: 12,
        indexedAt: "2026-01-01T00:01:00.000Z",
      }),
      aDocument({ filename: "queued.pdf", status: "queued" }),
      aDocument({ filename: "processing.pdf", status: "processing" }),
      aDocument({ filename: "failed.pdf", status: "failed", failureReason: "no_text_layer" }),
    ];
    bff.on("GET", "/api/documents", () => jsonResponse(200, { items, nextCursor: null }));
    renderApp();

    expect(within(await findRow("ready.pdf")).getByText("Ready")).toBeInTheDocument();
    expect(within(await findRow("queued.pdf")).getByText("Queued")).toBeInTheDocument();
    expect(within(await findRow("processing.pdf")).getByText("Processing")).toBeInTheDocument();
    expect(within(await findRow("failed.pdf")).getByText("Failed")).toBeInTheDocument();
  });

  it("shows a ready Document's format, size, Chunks, pages and upload time", async () => {
    const doc = aDocument({
      filename: "policy.pdf",
      sizeBytes: 2_621_440,
      status: "ready",
      chunkCount: 42,
      pageCount: 7,
      uploadedAt: "2026-03-04T10:20:00.000Z",
      indexedAt: "2026-03-04T10:21:00.000Z",
    });
    bff.on("GET", "/api/documents", () => jsonResponse(200, { items: [doc], nextCursor: null }));
    renderApp();

    const cells = within(await findRow("policy.pdf"))
      .getAllByRole("cell")
      .map((cell) => cell.textContent);
    const headers = screen.getAllByRole("columnheader").map((h) => h.textContent);
    const cellUnder = (header: string) => cells[headers.indexOf(header)];

    expect(cellUnder("Format")).toBe("PDF");
    expect(cellUnder("Size")).toBe("2.5 MB");
    expect(cellUnder("Chunks")).toBe("42");
    expect(cellUnder("Pages")).toBe("7");
    expect(cellUnder("Uploaded")).toBe("2026-03-04 10:20 UTC");
  });

  it("refreshes every 2 s while a Document is in progress", async () => {
    let status: "processing" | "ready" = "processing";
    bff.on("GET", "/api/documents", () =>
      jsonResponse(200, {
        items: [
          status === "processing"
            ? aDocument({ id: "a".repeat(64), filename: "policy.pdf", status })
            : aDocument({
                id: "a".repeat(64),
                filename: "policy.pdf",
                status,
                chunkCount: 3,
                indexedAt: "2026-01-01T00:01:00.000Z",
              }),
        ],
        nextCursor: null,
      }),
    );
    renderApp();
    expect(within(await findRow("policy.pdf")).getByText("Processing")).toBeInTheDocument();

    status = "ready";
    await vi.advanceTimersByTimeAsync(2000);

    expect(within(await findRow("policy.pdf")).getByText("Ready")).toBeInTheDocument();
  });

  it("explains why a Document failed and suggests uploading it again", async () => {
    bff.on("GET", "/api/documents", () =>
      jsonResponse(200, {
        items: [
          aDocument({ filename: "scan.pdf", status: "failed", failureReason: "no_text_layer" }),
        ],
        nextCursor: null,
      }),
    );
    renderApp();

    const row = await findRow("scan.pdf");
    expect(row).toHaveTextContent(/no text layer/i);
    expect(row).toHaveTextContent(/re-upload to retry/i);
  });

  it("loads the next 50 Documents on demand", async () => {
    const settled = { status: "failed", failureReason: "parse_error" } as const;
    const firstPage = Array.from({ length: 50 }, (_, i) =>
      aDocument({ filename: `p1-${i}.pdf`, ...settled }),
    );
    bff.on("GET", "/api/documents", (request) =>
      request.query.get("cursor") === "page-2"
        ? jsonResponse(200, {
            items: [aDocument({ filename: "p2-0.pdf", ...settled })],
            nextCursor: null,
          })
        : jsonResponse(200, { items: firstPage, nextCursor: "page-2" }),
    );
    renderApp();
    await findRow("p1-49.pdf");

    await user().click(screen.getByRole("button", { name: "Load more" }));

    expect(await findRow("p2-0.pdf")).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "p1-0.pdf" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Load more" })).not.toBeInTheDocument();
  });

  it("refreshes only the first page while a Document is in progress", async () => {
    const firstPage = [
      aDocument({ filename: "busy.pdf", status: "processing" }),
      ...Array.from({ length: 49 }, (_, i) =>
        aDocument({ filename: `p1-${i}.pdf`, status: "failed", failureReason: "parse_error" }),
      ),
    ];
    const secondPage = [aDocument({ filename: "p2-0.pdf", status: "queued" })];
    bff.on("GET", "/api/documents", (request) =>
      request.query.get("cursor") === "page-2"
        ? jsonResponse(200, { items: secondPage, nextCursor: null })
        : jsonResponse(200, { items: firstPage, nextCursor: "page-2" }),
    );
    renderApp();
    await user().click(await screen.findByRole("button", { name: "Load more" }));
    await findRow("p2-0.pdf");
    const secondPageCalls = () =>
      bff.requests.filter((r) => r.query.get("cursor") === "page-2").length;
    const before = secondPageCalls();

    await vi.advanceTimersByTimeAsync(6000);

    expect(secondPageCalls()).toBe(before);
    expect(screen.getByRole("cell", { name: "p2-0.pdf" })).toBeInTheDocument();
  });

  it("stops refreshing once every Document is settled", async () => {
    bff.on("GET", "/api/documents", () =>
      jsonResponse(200, {
        items: [
          aDocument({ filename: "failed.pdf", status: "failed", failureReason: "parse_error" }),
        ],
        nextCursor: null,
      }),
    );
    renderApp();
    await findRow("failed.pdf");
    const listCalls = () => bff.requests.filter((r) => r.method === "GET").length;
    const before = listCalls();

    await vi.advanceTimersByTimeAsync(10_000);

    expect(listCalls()).toBe(before);
  });
});

function file(name: string, type: string, sizeBytes = 16): File {
  const content = new Uint8Array(sizeBytes);
  return new File([content], name, { type });
}

async function pick(...files: File[]) {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTimeAsync });
  await user.upload(screen.getByLabelText(/choose files/i), files);
}

function uploadCalls(): SentRequest[] {
  return bff.requests.filter((r) => r.method === "POST" && r.path === "/api/documents");
}

describe("drop zone", () => {
  it("rejects an unsupported file in the browser without sending it", async () => {
    renderApp();

    await pick(file("contract.docx", "application/msword"));

    const outcome = await screen.findByRole("listitem", { name: "contract.docx" });
    expect(outcome).toHaveTextContent(/rejected/i);
    expect(outcome).toHaveTextContent(/unsupported format/i);
    expect(uploadCalls()).toHaveLength(0);
  });

  it("uploads files dropped onto it", async () => {
    bff.on("POST", "/api/documents", () =>
      jsonResponse(202, {
        results: [{ filename: "notes.txt", outcome: "accepted", documentId: "a".repeat(64) }],
      }),
    );
    renderApp();

    fireEvent.drop(screen.getByText(/drop files here/i), {
      dataTransfer: { files: [file("notes.txt", "text/plain")], types: ["Files"] },
    });

    expect(await screen.findByRole("listitem", { name: "notes.txt" })).toHaveTextContent(
      /accepted/i,
    );
  });

  it("refuses more than 10 files at once without sending any", async () => {
    renderApp();

    await pick(...Array.from({ length: 11 }, (_, i) => file(`note-${i}.txt`, "text/plain")));

    expect(await screen.findByText(/up to 10 files at a time/i)).toBeInTheDocument();
    expect(uploadCalls()).toHaveLength(0);
  });

  it("uploads valid files at once and shows each file's outcome from the server", async () => {
    bff.on("POST", "/api/documents", () =>
      jsonResponse(202, {
        results: [
          { filename: "notes.txt", outcome: "accepted", documentId: "a".repeat(64) },
          { filename: "policy.pdf", outcome: "duplicate", documentId: "b".repeat(64) },
          { filename: "terms.md", outcome: "replaced_failed", documentId: "c".repeat(64) },
        ],
      }),
    );
    renderApp();

    await pick(
      file("notes.txt", "text/plain"),
      file("policy.pdf", "application/pdf"),
      file("terms.md", "text/markdown"),
    );

    expect(await screen.findByRole("listitem", { name: "notes.txt" })).toHaveTextContent(
      /accepted/i,
    );
    expect(screen.getByRole("listitem", { name: "policy.pdf" })).toHaveTextContent(
      /already uploaded/i,
    );
    expect(screen.getByRole("listitem", { name: "terms.md" })).toHaveTextContent(/replaced/i);
    const sent = uploadCalls()[0]?.body;
    if (!(sent instanceof FormData)) throw new Error("upload was not sent as multipart form data");
    expect(sent.getAll("files").map((f) => (f as File).name)).toEqual([
      "notes.txt",
      "policy.pdf",
      "terms.md",
    ]);
  });

  it("shows an uploaded Document in the list without a reload", async () => {
    const uploaded = aDocument({ filename: "notes.txt", format: "txt", status: "queued" });
    let listed: unknown[] = [];
    bff.on("GET", "/api/documents", () => jsonResponse(200, { items: listed, nextCursor: null }));
    bff.on("POST", "/api/documents", () => {
      listed = [uploaded];
      return jsonResponse(202, {
        results: [{ filename: "notes.txt", outcome: "accepted", documentId: uploaded.id }],
      });
    });
    renderApp();

    await pick(file("notes.txt", "text/plain"));

    expect(within(await findRow("notes.txt")).getByText("Queued")).toBeInTheDocument();
  });
});

describe("error banner", () => {
  it("shows a failed request under the header until dismissed", async () => {
    bff.on("GET", "/api/documents", () =>
      jsonResponse(500, { error: { code: "internal_error", message: "Internal error" } }),
    );
    renderApp();

    const banner = await screen.findByRole("alert");
    expect(banner).toHaveTextContent("Internal error");

    await userEvent
      .setup({ advanceTimers: vi.advanceTimersByTimeAsync })
      .click(within(banner).getByRole("button", { name: /dismiss/i }));

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("error banner on uploads", () => {
  it("shows a refused upload request in the banner", async () => {
    bff.on("POST", "/api/documents", () =>
      jsonResponse(400, {
        error: { code: "validation_error", message: "Upload is larger than the limits allow" },
      }),
    );
    renderApp();

    await pick(file("notes.txt", "text/plain"));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Upload is larger than the limits allow",
    );
  });
});

describe("delete", () => {
  it("deletes one Document straight from its row", async () => {
    const doomed = aDocument({
      filename: "old.pdf",
      status: "failed",
      failureReason: "parse_error",
    });
    let listed = [doomed];
    bff.on("GET", "/api/documents", () => jsonResponse(200, { items: listed, nextCursor: null }));
    bff.on("DELETE", `/api/documents/${doomed.id}`, () => {
      listed = [];
      return new Response(null, { status: 204 });
    });
    renderApp();

    await user().click(
      within(await findRow("old.pdf")).getByRole("button", { name: "Delete old.pdf" }),
    );

    await waitFor(() => expect(screen.queryByRole("cell", { name: "old.pdf" })).toBeNull());
  });

  it("deletes the selected Documents after confirming in a dialog", async () => {
    const a = aDocument({ filename: "a.pdf", status: "failed", failureReason: "parse_error" });
    const b = aDocument({ filename: "b.pdf", status: "failed", failureReason: "parse_error" });
    const keep = aDocument({
      filename: "keep.pdf",
      status: "failed",
      failureReason: "parse_error",
    });
    let listed = [a, b, keep];
    bff.on("GET", "/api/documents", () => jsonResponse(200, { items: listed, nextCursor: null }));
    bff.on("POST", "/api/documents/bulk-delete", (request) => {
      const { ids } = request.body as { ids: string[] };
      listed = listed.filter((d) => !ids.includes(d.id));
      return jsonResponse(200, { deleted: ids, notFound: [] });
    });
    renderApp();
    const u = user();

    await u.click(within(await findRow("a.pdf")).getByRole("checkbox", { name: "Select a.pdf" }));
    await u.click(within(await findRow("b.pdf")).getByRole("checkbox", { name: "Select b.pdf" }));
    await u.click(screen.getByRole("button", { name: "Delete selected" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete 2 documents?" });
    await u.click(within(dialog).getByRole("button", { name: "Delete" }));

    await waitFor(() => expect(screen.queryByRole("cell", { name: "a.pdf" })).toBeNull());
    expect(screen.queryByRole("cell", { name: "b.pdf" })).toBeNull();
    expect(screen.getByRole("cell", { name: "keep.pdf" })).toBeInTheDocument();
  });
});

describe("selection", () => {
  it("caps selecting all loaded Documents at 100 and says so", async () => {
    const settled = { status: "failed", failureReason: "parse_error" } as const;
    const page = (n: number) =>
      Array.from({ length: 50 }, (_, i) => aDocument({ filename: `p${n}-${i}.pdf`, ...settled }));
    const pages = { first: page(1), "page-2": page(2), "page-3": page(3) };
    bff.on("GET", "/api/documents", (request) => {
      const cursor = request.query.get("cursor");
      if (cursor === "page-2")
        return jsonResponse(200, { items: pages["page-2"], nextCursor: "page-3" });
      if (cursor === "page-3")
        return jsonResponse(200, { items: pages["page-3"], nextCursor: null });
      return jsonResponse(200, { items: pages.first, nextCursor: "page-2" });
    });
    renderApp();
    const u = user();
    await u.click(await screen.findByRole("button", { name: "Load more" }));
    await findRow("p2-49.pdf");
    await u.click(screen.getByRole("button", { name: "Load more" }));
    await findRow("p3-49.pdf");

    await u.click(screen.getByRole("checkbox", { name: "Select all loaded" }));

    expect(screen.getByText(/selection is capped at 100/i)).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: "Delete selected" }));
    expect(
      await screen.findByRole("dialog", { name: "Delete 100 documents?" }),
    ).toBeInTheDocument();
  });

  it("drops selected Documents that are gone after a refresh", async () => {
    const a = aDocument({ filename: "a.pdf", status: "failed", failureReason: "parse_error" });
    const b = aDocument({ filename: "b.pdf", status: "failed", failureReason: "parse_error" });
    let listed = [a, b];
    bff.on("GET", "/api/documents", () => jsonResponse(200, { items: listed, nextCursor: null }));
    bff.on("DELETE", `/api/documents/${a.id}`, () => {
      listed = [b];
      return new Response(null, { status: 204 });
    });
    renderApp();
    const u = user();
    await u.click(within(await findRow("a.pdf")).getByRole("checkbox", { name: "Select a.pdf" }));
    await u.click(within(await findRow("b.pdf")).getByRole("checkbox", { name: "Select b.pdf" }));

    await u.click(within(await findRow("a.pdf")).getByRole("button", { name: "Delete a.pdf" }));
    await waitFor(() => expect(screen.queryByRole("cell", { name: "a.pdf" })).toBeNull());
    await u.click(screen.getByRole("button", { name: "Delete selected" }));

    expect(await screen.findByRole("dialog", { name: "Delete 1 document?" })).toBeInTheDocument();
  });
});

describe("flush", () => {
  it("empties the Corpus only after typing flush", async () => {
    let listed = [aDocument({ filename: "a.pdf", status: "failed", failureReason: "parse_error" })];
    bff.on("GET", "/api/documents", () => jsonResponse(200, { items: listed, nextCursor: null }));
    bff.on("DELETE", "/api/documents", () => {
      listed = [];
      return new Response(null, { status: 204 });
    });
    renderApp();
    const u = user();
    await findRow("a.pdf");

    await u.click(screen.getByRole("button", { name: "Flush" }));
    const dialog = await screen.findByRole("dialog", { name: /flush/i });
    const confirm = within(dialog).getByRole("button", { name: "Flush" });
    expect(confirm).toBeDisabled();
    await u.type(within(dialog).getByRole("textbox"), "flush");
    await u.click(confirm);

    await waitFor(() => expect(screen.queryByRole("cell", { name: "a.pdf" })).toBeNull());
    expect(bff.requests.find((r) => r.method === "DELETE")?.body).toEqual({ confirm: "flush" });
  });
});
