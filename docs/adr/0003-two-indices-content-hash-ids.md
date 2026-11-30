# Two indices and content-hash document IDs

Elasticsearch holds two indices behind aliases: `documents` (one record per **Document**: metadata, status, chunk count) and `chunks` (text, vector, page range or heading path, `documentId`). A **Document**'s ID is the sha256 of its bytes, written with `op_type: create`, so ES itself rejects a duplicate upload atomically, even when two identical uploads race.

## Considered Options

- **Single `chunks` index with document metadata copied onto each chunk**: listing **Documents** needs an aggregation, and status updates touch every chunk.
- **Random UUID plus a "hash exists?" query before insert**: leaves a race window between the check and the write.

## Consequences

- A re-upload of content whose **Document** is `failed` replaces that record instead of returning a duplicate.
- Deleting a **Document** removes its queued job, then its **Chunks** (`delete_by_query`), then the record; this order leaves a visible **Document** rather than orphaned **Chunks** if it stops halfway.
