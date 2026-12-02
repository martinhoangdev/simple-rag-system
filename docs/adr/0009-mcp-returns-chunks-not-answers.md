# MCP returns Chunks, not Answers

The MCP server exposes **Search** only: it returns ranked **Chunks** with citations and never calls the `ChatModel`. Every MCP client is already driven by a model that writes its own reply, so generating an **Answer** server-side would pay for two models and have the client paraphrase ours. The cost is that the grounding of ADR 0008 (restricted prompt, validated citations) no longer holds past our boundary; the client's model may mix in trained knowledge. We keep the similarity gate, so a **Search** with nothing relevant returns no **Chunks** instead of noise for the client to build on.

The server runs over stdio for local developer agents. **Chunk** text now reaches whichever model the client runs, which may be outside the EU-hosted Azure resource of ADR 0007. Until approved client models are agreed, the MCP server is used only with synthetic or otherwise non-client **Documents**.

## Considered Options

- **An `ask` tool returning the grounded Answer**: keeps ADR 0008's guarantees, but doubles model cost and latency, and the client rewrites the Answer anyway, which can drop the citations we validated.
- **Both tools**: possible later if a client needs validated Answers; not built until one does.
- **Streamable HTTP mounted in the Hono app**: needed for remote or shared clients, and with it auth. Deferred until such a client exists.

## Consequences

- An MCP reply carries no grounding guarantee from this system; the client is responsible for it.
- Opening MCP to real client data, or to remote clients, needs a new decision on approved models, transport and auth.
