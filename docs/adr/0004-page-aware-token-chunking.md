# Page-aware token chunking

**Chunks** are about 500 tokens with 75 tokens of overlap, counted with `cl100k_base` (the `text-embedding-3-*` tokenizer), split recursively on paragraph, then sentence, then word boundaries. PDF **Chunks** record `pageStart`/`pageEnd`, and Markdown is split on headings first, with each **Chunk** recording its `headingPath`, so citations stay precise without letting page or section length dictate **Chunk** size. This config is the baseline that later `pnpm eval` runs (recall@k, MRR) are measured against.

## Considered Options

- **One chunk per page**: simplest and gives free citations, but a dense policy page can exceed 1000 tokens and mix topics, which blurs its vector, and clauses crossing a page break get cut in half.
- **Semantic chunking (embedding-similarity boundaries)**: more embedding calls and harder to reason about; worth trying only once eval exists.
