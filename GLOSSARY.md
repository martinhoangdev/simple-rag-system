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

**Search**:
One natural-language request, optionally limited to a **Scope**, that returns the most relevant **Chunks** ranked by relevance, without an **Answer**. When no **Chunk** is relevant enough, it returns none.
_Avoid_: Query, lookup, retrieval request

**Answer**:
The reply to a **Question**, stated only from **Chunks** in the **Corpus**, never from general or trained knowledge, with every claim tied to a **Source**. It may cover only part of a **Question** if it names the part the **Corpus** does not support.
_Avoid_: Response, completion, reply

**Source**:
A **Chunk** that an **Answer** cites as support for a claim.
_Avoid_: Reference, evidence, context

**Unanswerable**:
The outcome of a **Question** when no **Chunk** in the **Corpus** supports an **Answer**; the user is told so instead of receiving one.
_Avoid_: No result, fallback, refusal, "I don't know"

## Procedure change

**Database object**:
A function, procedure, view or table in the demo database that a **Proposal** can change.
_Avoid_: SP, procka, entity

**Proposal**:
A stored, immutable change to one or more **Database objects**, with the SQL that undoes it and the **Chunks** that justify it.
_Avoid_: Patch, draft, suggestion

**Test case**:
A query whose result is compared before and after a **Proposal** is applied, optionally preceded by a statement such as a procedure call.
_Avoid_: Scenario, check

**Dry run**:
Running a **Proposal**'s **Test cases** before the change, after it and after its undo, then discarding all three, so the database stays as it was.
_Avoid_: Simulation, test run, preview

**Change**:
A **Proposal** applied to the database after it passed a **Dry run**; it can be reversed by a **Rollback**.
_Avoid_: Deployment, migration, release

**Rollback**:
Reversing a **Change** with its **Proposal**'s undo SQL, allowed only when no later **Change** touched the same **Database objects**.
_Avoid_: Revert, undo
