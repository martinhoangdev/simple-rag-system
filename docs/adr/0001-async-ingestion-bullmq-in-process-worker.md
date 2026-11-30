# Async ingestion on BullMQ with an in-process worker

Parsing, chunking and embedding a 20 MB PDF takes from seconds to over a minute, so `POST /api/documents` returns `202` and an **Ingestion job** on a BullMQ queue (Redis in Docker) does the work. The worker runs inside the API process for the MVP because raw uploads sit in the OS temp dir, which only that host can read; Redis still gives retries with backoff and keeps queued jobs across restarts.

## Considered Options

- **Synchronous request**: simplest, but long requests time out behind proxies and a restart loses work silently.
- **In-process queue without Redis**: no extra infrastructure, but no retries or durability.
- **Separate worker process**: rejected for now. It needs the raw file in shared storage (object store or a shared volume) instead of the temp dir; revisit when the app is containerized.

## Consequences

- On startup, **Documents** stuck in `processing` are marked `failed`, because their job died with the previous process. BullMQ's own stalled-job recovery would rerun that job and race the sweep, so the worker sets `maxStalledCount: 0` and the user re-uploads instead.
- Redis 8 ships under RSALv2/SSPL/AGPLv3; check this against UNIQA policy before production. Valkey is a drop-in replacement.
