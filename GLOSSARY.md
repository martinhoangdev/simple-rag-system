# simple-rag-system

Answers questions over documents that users upload, grounding each answer in passages retrieved from those documents.

## Ingestion

**Document**:
One uploaded file, identified by its content, so two uploads with identical bytes are the same **Document**.
_Avoid_: File, upload, record

**Chunk**:
A contiguous passage of a **Document**'s text, small enough to be retrieved and cited on its own, with a pointer back to where it sits in the **Document** (page range or heading path).
_Avoid_: Passage, segment, snippet, split

**Corpus**:
All **Documents** currently available for retrieval. There is one **Corpus**; it has no owners or tenants.
_Avoid_: Knowledge base, collection, database

**Ingestion job**:
The background unit of work that turns one uploaded **Document** into indexed **Chunks**, ending with the **Document** either ready or failed.
_Avoid_: Task, import, processing

**Flush**:
Removing every **Document**, every **Chunk** and every pending **Ingestion job**, leaving an empty **Corpus**.
_Avoid_: Reset, wipe, purge, clear
