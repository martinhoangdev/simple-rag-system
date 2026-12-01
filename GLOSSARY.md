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

## Retrieval

**Question**:
One natural-language request from a user, answered on its own without reference to earlier **Questions**, optionally limited to a **Scope**.
_Avoid_: Query, prompt, message, chat

**Scope**:
The **Documents** a **Question** is limited to. An empty **Scope** means the whole **Corpus**.
_Avoid_: Filter, selection, context

**Answer**:
The reply to a **Question**, stated only from **Chunks** in the **Corpus**, never from general or trained knowledge, with every claim tied to a **Source**. It may cover only part of a **Question** if it names the part the **Corpus** does not support.
_Avoid_: Response, completion, reply

**Source**:
A **Chunk** that an **Answer** cites as support for a claim.
_Avoid_: Reference, evidence, context

**Unanswerable**:
The outcome of a **Question** when no **Chunk** in the **Corpus** supports an **Answer**; the user is told so instead of receiving one.
_Avoid_: No result, fallback, refusal, "I don't know"
