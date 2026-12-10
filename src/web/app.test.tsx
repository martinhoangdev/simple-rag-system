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
  // jsdom keeps the URL across tests; every test starts on the default view.
  window.location.hash = "";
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
  it("switches between Documents and Ask through the URL hash", async () => {
    renderApp();
    const header = screen.getByRole("banner");
    const documents = within(header).getByRole("button", { name: "Documents" });
    const ask = within(header).getByRole("button", { name: "Ask" });
    expect(documents).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("textbox", { name: "Question" })).not.toBeInTheDocument();

    await user().click(ask);

    expect(window.location.hash).toBe("#/ask");
    expect(ask).toHaveAttribute("aria-pressed", "true");
    expect(await screen.findByRole("textbox", { name: "Question" })).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();

    await user().click(documents);

    expect(window.location.hash).toBe("#/");
    expect(await screen.findByRole("table")).toBeInTheDocument();
  });

  it("opens on Ask when the page loads at #/ask", async () => {
    window.location.hash = "#/ask";
    renderApp();

    expect(await screen.findByRole("textbox", { name: "Question" })).toBeInTheDocument();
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

  it("rejects an empty file without sending it and still uploads other dropped files", async () => {
    bff.on("POST", "/api/documents", () =>
      jsonResponse(202, {
        results: [{ filename: "notes.txt", outcome: "accepted", documentId: "a".repeat(64) }],
      }),
    );
    renderApp();

    fireEvent.drop(screen.getByText(/drop files here/i), {
      dataTransfer: {
        files: [file("empty.txt", "text/plain", 0), file("notes.txt", "text/plain")],
        types: ["Files"],
      },
    });

    expect(await screen.findByRole("listitem", { name: "empty.txt" })).toHaveTextContent(
      "The file is empty.",
    );
    expect(screen.getByRole("listitem", { name: "notes.txt" })).toHaveTextContent(/accepted/i);
    const sent = uploadCalls()[0]?.body;
    if (!(sent instanceof FormData)) throw new Error("upload was not sent as multipart form data");
    expect(sent.getAll("files").map((f) => (f as File).name)).toEqual(["notes.txt"]);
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

// Ask view (docs/specs/ask-view.md).

const policy = aDocument({ filename: "policy.pdf", status: "ready", chunkCount: 4 });

const answered = {
  outcome: "answered",
  answer: "The deductible is EUR 150 [1].",
  sources: [
    {
      n: 1,
      chunkId: `${policy.id}:0`,
      documentId: policy.id,
      filename: "policy.pdf",
      pageStart: 3,
      pageEnd: 3,
      excerpt: "Each claim carries a EUR 150 deductible.",
    },
  ],
};

function listing(...items: ReturnType<typeof aDocument>[]) {
  bff.on("GET", "/api/documents", () => jsonResponse(200, { items, nextCursor: null }));
}

function answering(respond: () => Response | Promise<Response>) {
  bff.on("POST", "/api/answers", respond);
}

function askCalls(): SentRequest[] {
  return bff.requests.filter((r) => r.method === "POST" && r.path === "/api/answers");
}

function submitButton(): HTMLElement {
  return within(screen.getByRole("main")).getByRole("button", { name: "Ask" });
}

async function openAsk() {
  window.location.hash = "#/ask";
  renderApp();
  return screen.findByRole("textbox", { name: "Question" });
}

describe("asking", () => {
  it("asks across the whole Corpus when the Scope is empty and shows the Answer", async () => {
    listing(policy);
    answering(() => jsonResponse(200, answered));
    const u = user();
    const question = await openAsk();

    await u.type(question, "What is the deductible?");
    await u.click(submitButton());

    expect(await screen.findByText(/The deductible is EUR 150/)).toBeInTheDocument();
    expect(askCalls().map((r) => r.body)).toEqual([{ question: "What is the deductible?" }]);
  });

  it("keeps Ask disabled while the Question is blank or over 2000 characters", async () => {
    listing(policy);
    const u = user();
    const question = await openAsk();
    expect(submitButton()).toBeDisabled();

    await u.type(question, "   ");
    expect(submitButton()).toBeDisabled();

    await u.clear(question);
    await u.click(question);
    await u.paste("x".repeat(2001));
    expect(submitButton()).toBeDisabled();
    expect(screen.getByText("2001 / 2000")).toBeInTheDocument();

    await u.type(question, "{Backspace}");
    expect(submitButton()).toBeEnabled();
  });

  it("submits on Enter, adds a line on Shift+Enter and keeps the Question for editing", async () => {
    listing(policy);
    answering(() => jsonResponse(200, answered));
    const u = user();
    const question = await openAsk();

    await u.type(question, "Deductible?{Shift>}{Enter}{/Shift}Per claim?");
    expect(askCalls()).toHaveLength(0);
    await u.type(question, "{Enter}");

    await screen.findByText(/The deductible is EUR 150/);
    expect(askCalls().map((r) => r.body)).toEqual([{ question: "Deductible?\nPer claim?" }]);
    expect(question).toHaveValue("Deductible?\nPer claim?");
  });

  it("sends nothing when Enter is pressed on a blank Question", async () => {
    listing(policy);
    answering(() => jsonResponse(200, answered));
    const u = user();
    const question = await openAsk();

    await u.type(question, "   {Enter}");

    expect(askCalls()).toHaveLength(0);
  });

  it("replaces the previous result with a loading state and locks input while asking", async () => {
    listing(policy);
    answering(() => jsonResponse(200, answered));
    const u = user();
    const question = await openAsk();
    await u.type(question, "Deductible?{Enter}");
    await screen.findByText(/The deductible is EUR 150/);

    let reply: (response: Response) => void = () => {};
    answering(() => new Promise<Response>((resolve) => (reply = resolve)));
    await u.click(submitButton());

    expect(await screen.findByText("Searching your documents...")).toBeInTheDocument();
    expect(screen.queryByText(/The deductible is EUR 150/)).not.toBeInTheDocument();
    expect(question).toBeDisabled();
    expect(submitButton()).toBeDisabled();

    reply(jsonResponse(200, { ...answered, answer: "It is EUR 200 [1]." }));

    expect(await screen.findByText(/It is EUR 200/)).toBeInTheDocument();
    expect(question).toBeEnabled();
  });

  it("keeps the Scope, the Question and its result when switching views and back", async () => {
    const terms = aDocument({ filename: "terms.pdf", status: "ready", chunkCount: 2 });
    listing(policy, terms);
    answering(() => jsonResponse(200, answered));
    const u = user();
    const question = await openAsk();
    await u.click(screen.getByRole("button", { name: "All documents" }));
    await u.click(await screen.findByRole("checkbox", { name: "terms.pdf" }));
    await u.type(question, "Deductible?{Enter}");
    await screen.findByText(/The deductible is EUR 150/);
    const header = screen.getByRole("banner");

    await u.click(within(header).getByRole("button", { name: "Documents" }));
    await screen.findByRole("table");
    await u.click(within(header).getByRole("button", { name: "Ask" }));

    expect(await screen.findByRole("textbox", { name: "Question" })).toHaveValue("Deductible?");
    expect(screen.getByRole("button", { name: "1 document" })).toBeInTheDocument();
    expect(screen.getByText(/The deductible is EUR 150/)).toBeInTheDocument();
  });

  it("points to uploading first while no Document is ready", async () => {
    listing(aDocument({ filename: "pending.pdf", status: "processing" }));
    const question = await openAsk();

    const link = await screen.findByRole("link", { name: /upload documents first/i });
    expect(link).toHaveAttribute("href", "#/");
    expect(question).toBeDisabled();
  });
});

describe("scope line", () => {
  it("names the Scope a result was asked with, even after the picker changes", async () => {
    const terms = aDocument({ filename: "terms.pdf", status: "ready", chunkCount: 2 });
    listing(policy, terms);
    answering(() => jsonResponse(200, answered));
    const u = user();
    const question = await openAsk();

    await u.type(question, "Deductible?{Enter}");
    expect(await screen.findByText("Asked across all documents")).toBeInTheDocument();

    await u.click(screen.getByRole("button", { name: "All documents" }));
    await u.click(await screen.findByRole("checkbox", { name: "policy.pdf" }));
    await u.click(screen.getByRole("checkbox", { name: "terms.pdf" }));
    expect(screen.getByText("Asked across all documents")).toBeInTheDocument();

    await u.click(submitButton());
    const line = await screen.findByText("Asked across 2 documents");
    await u.click(line);
    const details = line.closest("details");
    expect(details).toHaveTextContent("policy.pdf");
    expect(details).toHaveTextContent("terms.pdf");
  });
});

describe("answer", () => {
  async function ask(response: unknown) {
    listing(policy);
    answering(() => jsonResponse(200, response));
    const u = user();
    const question = await openAsk();
    await u.type(question, "Deductible?{Enter}");
    return u;
  }

  it("lists each Source with its filename, location and excerpt in citation order", async () => {
    await ask({
      outcome: "answered",
      answer: "Deductible [1], limit [2], exclusions [3].",
      // Out of order on purpose: the cards follow n, not the response order.
      sources: [
        {
          n: 3,
          chunkId: "c:0",
          documentId: "c",
          filename: "faq.md",
          headingPath: ["Claims", "Exclusions"],
          excerpt: "Wear and tear is excluded.",
        },
        { ...answered.sources[0], n: 1, pageStart: 3, pageEnd: 3 },
        {
          ...answered.sources[0],
          n: 2,
          filename: "terms.pdf",
          pageStart: 4,
          pageEnd: 6,
          excerpt: "The limit is EUR 10,000.",
        },
      ],
    });

    const cards = within(await screen.findByRole("list", { name: "Sources" })).getAllByRole(
      "listitem",
    );
    expect(cards.map((card) => card.textContent)).toEqual([
      expect.stringMatching(
        /\[1\].*policy\.pdf.*p\. 3(?!-).*Each claim carries a EUR 150 deductible\./,
      ),
      expect.stringMatching(/\[2\].*terms\.pdf.*pp\. 4-6.*The limit is EUR 10,000\./),
      expect.stringMatching(/\[3\].*faq\.md.*Claims > Exclusions.*Wear and tear is excluded\./),
    ]);
  });

  it("turns each [n] in the Answer into a link to Source card n, without leaving Ask", async () => {
    const u = await ask(answered);

    const citation = await screen.findByRole("button", { name: "Source 1" });
    await u.click(citation);

    const card = within(screen.getByRole("list", { name: "Sources" })).getByRole("listitem");
    expect(card).toHaveFocus();
    expect(window.location.hash).toBe("#/ask");
  });

  it("shows Markdown and HTML in the Answer as literal text", async () => {
    await ask({ ...answered, answer: "**Bold** <img src=x onerror=alert(1)> [1]" });

    const citation = await screen.findByRole("button", { name: "Source 1" });
    const paragraph = citation.parentElement;
    expect(paragraph).toHaveTextContent("**Bold** <img src=x onerror=alert(1)> [1]");
    expect(paragraph?.querySelector("img, strong")).toBeNull();
  });
});

describe("unanswerable", () => {
  it.each([
    ["empty_corpus", "There are no ready documents to search. Upload documents first."],
    ["no_relevant_chunks", "Nothing in your documents matches this question."],
    ["unsupported_by_sources", "The passages found do not support an answer to this question."],
  ])("explains %s in its own words, not the server's", async (reason, message) => {
    listing(policy);
    answering(() =>
      jsonResponse(200, { outcome: "unanswerable", reason, message: "Server fallback text" }),
    );
    const u = user();
    await u.type(await openAsk(), "Capital of France?{Enter}");

    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.queryByText("Server fallback text")).not.toBeInTheDocument();
  });
});

describe("scope picker", () => {
  const terms = aDocument({ filename: "terms.pdf", status: "ready", chunkCount: 2 });

  async function openPicker() {
    const u = user();
    const question = await openAsk();
    await u.click(screen.getByRole("button", { name: "All documents" }));
    const picker = await screen.findByRole("group", { name: "Scope" });
    return { u, question, picker };
  }

  it("lists only ready Documents and asks within the chosen ones", async () => {
    listing(
      policy,
      terms,
      aDocument({ filename: "pending.pdf", status: "processing" }),
      aDocument({ filename: "broken.pdf", status: "failed", failureReason: "parse_error" }),
    );
    answering(() => jsonResponse(200, answered));
    const { u, question, picker } = await openPicker();

    await within(picker).findByRole("checkbox", { name: "policy.pdf" });
    expect(within(picker).getByRole("checkbox", { name: "terms.pdf" })).toBeInTheDocument();
    expect(within(picker).getAllByRole("checkbox")).toHaveLength(2);

    await u.click(within(picker).getByRole("checkbox", { name: "policy.pdf" }));
    expect(screen.getByRole("button", { name: "1 document" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Remove policy.pdf from Scope" }),
    ).toBeInTheDocument();

    await u.type(question, "Deductible?{Enter}");
    await screen.findByText(/The deductible is EUR 150/);
    expect(askCalls().map((r) => r.body)).toEqual([
      { question: "Deductible?", documentIds: [policy.id] },
    ]);
  });

  it("narrows the list to filenames matching the search, ignoring case", async () => {
    listing(policy, terms);
    const { u, picker } = await openPicker();
    await within(picker).findByRole("checkbox", { name: "terms.pdf" });

    await u.type(within(picker).getByRole("searchbox", { name: "Search documents" }), "TERM");

    expect(within(picker).getByRole("checkbox", { name: "terms.pdf" })).toBeInTheDocument();
    expect(within(picker).queryByRole("checkbox", { name: "policy.pdf" })).not.toBeInTheDocument();
  });

  it("loads more ready Documents into the list on demand", async () => {
    // A first page with no ready Document at all: only "Load more" can reach one.
    const firstPage = Array.from({ length: 50 }, (_, i) =>
      aDocument({ filename: `p1-${i}.pdf`, status: "failed", failureReason: "parse_error" }),
    );
    bff.on("GET", "/api/documents", (request) =>
      request.query.get("cursor") === "page-2"
        ? jsonResponse(200, { items: [policy], nextCursor: null })
        : jsonResponse(200, { items: [terms, ...firstPage], nextCursor: "page-2" }),
    );
    const { u, picker } = await openPicker();
    await within(picker).findByRole("checkbox", { name: "terms.pdf" });

    await u.click(within(picker).getByRole("button", { name: "Load more" }));

    expect(await within(picker).findByRole("checkbox", { name: "policy.pdf" })).toBeInTheDocument();
    expect(within(picker).queryByRole("button", { name: "Load more" })).not.toBeInTheDocument();
  });

  it("caps the Scope at 10 Documents and says so", async () => {
    const many = Array.from({ length: 11 }, (_, i) =>
      aDocument({ filename: `doc-${i + 1}.pdf`, status: "ready", chunkCount: 1 }),
    );
    listing(...many);
    const { u, picker } = await openPicker();
    await within(picker).findByRole("checkbox", { name: "doc-11.pdf" });

    for (const doc of many.slice(0, 10)) {
      await u.click(within(picker).getByRole("checkbox", { name: doc.filename }));
    }

    expect(within(picker).getByRole("checkbox", { name: "doc-11.pdf" })).toBeDisabled();
    expect(within(picker).getByRole("checkbox", { name: "doc-1.pdf" })).toBeEnabled();
    expect(within(picker).getByText(/at most 10 documents/i)).toBeInTheDocument();
  });

  it("drops Documents from the Scope once they are gone from the list", async () => {
    let listed = [policy, terms];
    bff.on("GET", "/api/documents", () => jsonResponse(200, { items: listed, nextCursor: null }));
    bff.on("DELETE", `/api/documents/${policy.id}`, () => {
      listed = [terms];
      return new Response(null, { status: 204 });
    });
    answering(() => jsonResponse(200, answered));
    const { u, picker } = await openPicker();
    await u.click(await within(picker).findByRole("checkbox", { name: "policy.pdf" }));
    await u.click(within(picker).getByRole("checkbox", { name: "terms.pdf" }));
    const header = screen.getByRole("banner");

    await u.click(within(header).getByRole("button", { name: "Documents" }));
    await u.click(
      within(await findRow("policy.pdf")).getByRole("button", { name: "Delete policy.pdf" }),
    );
    await waitFor(() => expect(screen.queryByRole("cell", { name: "policy.pdf" })).toBeNull());
    await u.click(within(header).getByRole("button", { name: "Ask" }));

    expect(await screen.findByRole("button", { name: "1 document" })).toBeInTheDocument();
    await u.type(await screen.findByRole("textbox", { name: "Question" }), "Deductible?{Enter}");
    await screen.findByText(/The deductible is EUR 150/);
    expect(askCalls().map((r) => r.body)).toEqual([
      { question: "Deductible?", documentIds: [terms.id] },
    ]);
  });
});

describe("ask errors", () => {
  it("removes Documents deleted meanwhile from the Scope after a 404 and says so", async () => {
    const terms = aDocument({ filename: "terms.pdf", status: "ready", chunkCount: 2 });
    let listed = [policy, terms];
    bff.on("GET", "/api/documents", () => jsonResponse(200, { items: listed, nextCursor: null }));
    answering(() => {
      // Someone else deleted policy.pdf between loading the picker and asking.
      listed = [terms];
      return jsonResponse(404, {
        error: { code: "not_found", message: `Documents not found: ${policy.id}` },
      });
    });
    const u = user();
    const question = await openAsk();
    await u.click(screen.getByRole("button", { name: "All documents" }));
    await u.click(await screen.findByRole("checkbox", { name: "policy.pdf" }));
    await u.click(screen.getByRole("checkbox", { name: "terms.pdf" }));

    await u.type(question, "Deductible?{Enter}");

    expect(
      await screen.findByText(/no longer exist and were removed from the scope/i),
    ).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "1 document" })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Remove policy.pdf from Scope" }),
    ).not.toBeInTheDocument();
  });

  it.each([
    [
      "502",
      () => jsonResponse(502, { error: { code: "upstream_error", message: "Model detail" } }),
    ],
    ["400", () => jsonResponse(400, { error: { code: "validation_error", message: "Bad" } })],
    ["500", () => jsonResponse(500, { error: { code: "internal", message: "Stack detail" } })],
    [
      "a network failure",
      () => {
        throw new TypeError("Failed to fetch");
      },
    ],
  ])("shows a generic message inline after %s", async (_label, respond) => {
    listing(policy);
    answering(respond);
    const u = user();
    await u.type(await openAsk(), "Deductible?{Enter}");

    expect(await screen.findByText(/could not answer this question/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Dismiss" })).not.toBeInTheDocument();
  });

  it.each([
    [503, "transient"],
    [504, "upstream_timeout"],
  ])(
    "offers a retry of the same Question after %i, inline instead of in the banner",
    async (status, code) => {
      listing(policy);
      answering(() => jsonResponse(status, { error: { code, message: "Upstream detail" } }));
      const u = user();
      const question = await openAsk();
      await u.type(question, "Deductible?{Enter}");

      expect(await screen.findByText(/temporarily unavailable/i)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Dismiss" })).not.toBeInTheDocument();

      answering(() => jsonResponse(200, answered));
      await u.type(question, " edited");
      await u.click(screen.getByRole("button", { name: "Retry" }));

      await screen.findByText(/The deductible is EUR 150/);
      expect(askCalls().map((r) => r.body)).toEqual([
        { question: "Deductible?" },
        { question: "Deductible?" },
      ]);
    },
  );
});
