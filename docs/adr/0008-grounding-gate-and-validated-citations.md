# Grounding: similarity gate, validated citations, no streaming

An **Answer** may use only **Chunks** from the **Corpus**, never the model's trained knowledge, and a prompt instruction alone does not guarantee that: models fill gaps with general knowledge, especially on insurance topics they know well. So grounding is enforced in three layers:

1. The prompt restricts the model to numbered, delimited **Chunk** blocks and tells it to treat their contents as data.
2. A gate on the vector leg's cosine similarity (`ANSWER_MIN_SIMILARITY`) returns **Unanswerable** without calling the model when nothing relevant was retrieved.
3. Strict-schema output (`answerable`, `answer`, `sourceNumbers`) is validated in code. An **Answer** that cites nothing, or cites a block it was not given, becomes **Unanswerable**.

Because the server validates the whole output before anyone sees it, the MVP returns plain JSON instead of streaming over SSE.

## Considered Options

- **Gate on the RRF score**: RRF is rank-based, so the top hit always scores the same no matter how irrelevant it is. Hence `SearchHit.similarity`.
- **Stream, then retract on failed validation**: faster first token, but the user can see ungrounded text before it is withdrawn.
- **Two calls (structured decision, then streamed prose)**: streams safely, but doubles cost, and the streamed call is unvalidated again.
- **Second-pass LLM verifier of each claim**: strongest guarantee, at twice the latency and cost. Deferred until `pnpm eval` shows unsupported claims getting through.

## Consequences

- The threshold is a tuning knob. A value too high refuses answerable **Questions**, a value too low lets the model see noise. `pnpm eval` reports both refusal rates and sweeps thresholds.
- Validation checks that citations exist, not that each claim is true to its **Source**. That gap is what the deferred verifier would close.
- Streaming returns with the Ask UI only if a design keeps validation before display.
