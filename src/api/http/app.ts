import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { validator } from "hono/validator";
import { z } from "zod";
import type { UploadFile } from "../../ingestion/upload-documents.ts";
import { MAX_LIST_LIMIT } from "../../shared/corpus/corpus-rules.ts";
import {
  ConflictError,
  NotFoundError,
  TransientError,
  UpstreamError,
  UpstreamTimeoutError,
  ValidationError,
} from "../../shared/errors.ts";
import { answerRequestSchema } from "../../shared/schemas/answer.ts";
import type { ErrorBody } from "../../shared/schemas/error.ts";
import { MAX_UPLOAD_FILE_BYTES, MAX_UPLOAD_FILES } from "../../shared/schemas/upload.ts";
import type { AnswerServices } from "./answer-services.ts";
import type { DocumentServices } from "./document-services.ts";

// Every byte the largest legal upload can need, plus room for multipart framing; anything bigger
// is refused before it is buffered.
const MAX_UPLOAD_BODY_BYTES = MAX_UPLOAD_FILES * MAX_UPLOAD_FILE_BYTES + 1024 * 1024;

const listQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(MAX_LIST_LIMIT).default(50),
  cursor: z.string().min(1).optional(),
});
const bulkDeleteSchema = z.object({ ids: z.array(z.string()) });
const flushSchema = z.object({ confirm: z.literal("flush") });

function parseWith<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const result = schema.safeParse(value);
  if (!result.success) throw new ValidationError(z.prettifyError(result.error));
  return result.data;
}

// Thin adapter: validates input, calls a service, maps errors (AGENTS.md).
export function createApp(services: DocumentServices, answerServices: AnswerServices) {
  const documents = new Hono()
    .post(
      "/",
      bodyLimit({
        maxSize: MAX_UPLOAD_BODY_BYTES,
        onError: () => {
          throw new ValidationError("Upload is larger than the limits allow");
        },
      }),
      async (c) => {
        const body = await c.req.parseBody({ all: true }).catch(() => {
          throw new ValidationError("Request body must be multipart/form-data");
        });
        const files = [body.files ?? []].flat().filter((value) => value instanceof File);
        const uploads: UploadFile[] = await Promise.all(
          files.map(async (file) => ({
            filename: file.name,
            mimeType: file.type,
            bytes: new Uint8Array(await file.arrayBuffer()),
          })),
        );
        return c.json(await services.upload(uploads), 202);
      },
    )
    .get(
      "/",
      validator("query", (value) => parseWith(listQuerySchema, value)),
      async (c) => {
        const { limit, cursor } = c.req.valid("query");
        return c.json(await services.list(cursor === undefined ? { limit } : { limit, cursor }));
      },
    )
    .get("/:id", async (c) => c.json(await services.get(c.req.param("id"))))
    .delete("/:id", async (c) => {
      await services.remove(c.req.param("id"));
      return c.body(null, 204);
    })
    .post(
      "/bulk-delete",
      validator("json", (value) => parseWith(bulkDeleteSchema, value)),
      async (c) => c.json(await services.removeMany(c.req.valid("json").ids)),
    )
    .delete(
      "/",
      validator("json", (value) => parseWith(flushSchema, value)),
      async (c) => {
        await services.flush();
        return c.body(null, 204);
      },
    );

  const answers = new Hono().post(
    "/",
    validator("json", (value) => parseWith(answerRequestSchema, value)),
    async (c) => {
      const { question, documentIds } = c.req.valid("json");
      return c.json(
        await answerServices.answer(documentIds ? { question, documentIds } : { question }),
      );
    },
  );

  return new Hono()
    .route("/api/documents", documents)
    .route("/api/answers", answers)
    .notFound((c) =>
      c.json({ error: { code: "not_found", message: "No such route" } } satisfies ErrorBody, 404),
    )
    .onError((error, c) => {
      const mapped = toHttpError(error);
      const body: ErrorBody = { error: { code: mapped.code, message: mapped.message } };
      return c.json(body, mapped.status);
    });
}

export type AppType = ReturnType<typeof createApp>;

function toHttpError(error: Error): {
  status: 400 | 404 | 409 | 500 | 502 | 503 | 504;
  code: string;
  message: string;
} {
  if (error instanceof ValidationError)
    return { status: 400, code: error.code, message: error.message };
  if (error instanceof NotFoundError)
    return { status: 404, code: error.code, message: error.message };
  if (error instanceof ConflictError)
    return { status: 409, code: error.code, message: error.message };
  // Codes tell the client what happened; messages stay generic because upstream text can echo
  // request details.
  if (error instanceof UpstreamError)
    return { status: 502, code: error.code, message: "A dependency returned an unusable answer" };
  if (error instanceof TransientError)
    return { status: 503, code: error.code, message: "A dependency is temporarily unavailable" };
  if (error instanceof UpstreamTimeoutError)
    return { status: 504, code: error.code, message: "A dependency did not answer in time" };
  // Hono's own 4xx, such as a malformed JSON body.
  if (error instanceof HTTPException && error.status < 500) {
    return { status: 400, code: "validation_error", message: "Invalid request" };
  }
  // Anything else may carry upstream detail (ES, Azure, file paths); clients get a generic message.
  return { status: 500, code: "internal_error", message: "Internal error" };
}
