import { z } from "zod";

// The body of every non-2xx BFF response. The server builds it; the web client parses it.
export const errorBodySchema = z.object({
  error: z.object({ code: z.string().min(1), message: z.string() }),
});
export type ErrorBody = z.infer<typeof errorBodySchema>;
