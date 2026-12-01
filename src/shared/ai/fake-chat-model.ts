import type { ChatModel, ChatRequest } from "./chat-model.ts";

// Scripted outputs for tests, no network. Each call takes the next reply: a string is returned
// as the raw model output, an Error is thrown. Requests are kept so tests can see what was sent.
export class FakeChatModel implements ChatModel {
  readonly model: string;
  readonly requests: ChatRequest[] = [];
  readonly #replies: (string | Error)[];

  constructor(replies: readonly (string | Error)[] = [], options: { model?: string } = {}) {
    this.#replies = [...replies];
    this.model = options.model ?? "fake-chat-model";
  }

  async complete(req: ChatRequest): Promise<string> {
    this.requests.push(req);
    const reply = this.#replies.shift();
    if (reply === undefined) throw new Error("FakeChatModel has no scripted reply left");
    if (reply instanceof Error) throw reply;
    return reply;
  }
}
