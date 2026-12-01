import { describe, expect, it } from "vitest";
import { ApiError, createApi } from "./api.ts";
import { createFakeBff, jsonResponse } from "./fake-bff.ts";

describe("createApi", () => {
  it("turns a BFF error body into an ApiError with its status, code and message", async () => {
    const bff = createFakeBff();
    bff.on("GET", "/api/documents", () =>
      jsonResponse(400, { error: { code: "validation_error", message: "limit is too large" } }),
    );

    const error = await createApi(bff.fetch)
      .listDocuments()
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 400,
      code: "validation_error",
      message: "limit is too large",
    });
  });

  it("still gives an ApiError when the error body is not the BFF's shape", async () => {
    const bff = createFakeBff();
    bff.on(
      "GET",
      "/api/documents",
      () => new Response("<html>Bad Gateway</html>", { status: 502 }),
    );

    const error = await createApi(bff.fetch)
      .listDocuments()
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 502, code: "unexpected_response" });
  });

  it("turns a network failure into an ApiError", async () => {
    const offline: typeof fetch = () => Promise.reject(new TypeError("Failed to fetch"));

    const error = await createApi(offline)
      .listDocuments()
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 0, code: "network_error" });
  });
});
