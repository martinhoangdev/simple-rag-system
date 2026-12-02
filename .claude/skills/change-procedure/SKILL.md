---
name: change-procedure
description: Change a Postgres procedure, function, view, lookup table or constraint according to a change request found in uploaded documents, through gated approval and a before/after dry run. Use when the user asks to change, update or fix an SP, procedure, function or view ("zmeň procku", "uprav SP"), possibly with a vague name, or asks to apply what a document (minutes, e-mail, directive, bulletin) says should change in the database.
---

# Change a procedure from a document

The request names the change vaguely; the **source** is a set of chunks from a document in the Corpus, the **target** is an object in the demo Postgres database. Every step ends at a **gate**: you recommend one option with its reason ("chunk 2 fits best because ... Use it?"), and the user confirms it or picks another. Approval at one gate covers that gate only; the next step starts on the user's yes. When the user corrects something, return to the step that owns it and rebuild from there.

## Tools

| Server | Tool | Use |
|---|---|---|
| `simple-rag` | `list_documents`, `search` | find the source |
| `pg-procedures` | `find_objects`, `get_object`, `get_table` | find and read targets |
| `pg-procedures` | `propose_change`, `dry_run`, `apply_change`, `rollback_change` | change the database |

The database is reached only through `pg-procedures`; this keeps every change behind a stored proposal and an audit row. When a tool above is unavailable, stop and tell the user which one is missing.

## 1. Source chunk

Documents can run to thousands of pages, so the source is read through `search` hits only.

1. `search` with the user's wording and with the domain terms it implies (e.g. "neplatiči" also as "pozastavenie zmluvy", "neuhradený predpis"). Use `list_documents` when the user names a document.
2. Show the hits numbered: document, page or heading, and the passage that matters.

Gate 1: recommend the chunk that best carries the requested change, with the reason. Done when the user has confirmed one chunk, and with it one document.

## 2. Source passages

One chunk can miss a later reply that overrides it or a note that postpones it.

1. `search` again, scoped to the confirmed document (`documentIds`), in several phrasings: the rule itself, its current value, and decision words ("schválené", "finálne", "nahrádza", "odkladá", "ruší").
2. Show the hits numbered, each with a status:
   - **decided**: implement,
   - **superseded**: a later passage replaces it; name the passage,
   - **postponed** or **proposed only**: leave the database as it is,
   - **out of database**: a process, marketing or legal change.

   When two passages disagree, the later one by date wins.

Gate 2: recommend which chunks form the source and which changes in them to apply, and list the searches you ran so the user can judge what retrieval may have missed. Done when the user has confirmed the source chunks and the changes.

## 3. Target

For each picked change:

1. `find_objects` by the names in the request and by the terms and current values in the quote (table and column names, constants such as `30`, `0.05`, status codes).
2. `get_object` on the strongest candidates and `get_table` on the tables they read or write.
3. Decide where the rule lives: a routine body, a view, a row in a lookup table (`UPDATE`) or a constraint. A rule can live in several places; list each one.

Gate 3: show one to three candidates per change, each with the line that encodes the rule today, and recommend one with the reason. Done when every picked change maps to confirmed targets.

## 4. Proposal

1. Write the new definition as the smallest change that carries the rule. Keep the signature unless the change needs a new one. Add a one-line comment naming the source document and its date.
2. Write the **revert**: the SQL that restores today's state, built from the definitions and rows you read in step 3.
3. Write the **trace**: each changed line next to the quote that requires it.
4. Name the **ripple**: dependent views, callers, and places the document implies but does not state (a new status value that views or procedures do not handle yet). Include a dependent view in the proposal when the change forces it.
5. Write the **test cases**: the boundary of every changed threshold (just below, at, just above), every affected category, and one unaffected case. Each case is an `observe` SELECT, preceded by a `run` statement when the target is a procedure that writes (e.g. `CALL` it, then count the affected rows).
6. `propose_change` with the targets, the forward SQL, the revert, the confirmed source chunk IDs and the rationale. It returns a `proposalId` and the diff; a SQL error comes back with the Postgres message, so fix and propose again.

Gate 4: show the diff, the trace, the ripple and the test cases, and ask whether the change is right. Done when every changed line has a quote in the trace.

## 5. Dry run

`dry_run(proposalId, cases)` runs the cases on the old definition, after the change and after the revert, then discards everything. A Proposal passes only when the revert restores the old state. Show the result as a before/after table:

```
Prípad              Pred     Po       Zmena
vek 69              1.10     1.10     -
vek 70              1.10     1.25     +0.15   očakávané (sadzobník PZP, 14. 11.)
```

Mark every row that changed without a quote explaining it, and every expected change that did not happen. For data-changing procedures show the affected rows or counts too.

Gate 5: ask whether to apply. Done when the user has seen every unexpected row explained or fixed.

## 6. Apply

`apply_change(proposalId)`. Report the `changeId`, the objects changed and that `rollback_change(changeId)` restores the previous definition.
