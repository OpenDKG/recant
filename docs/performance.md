# Scale and live validation

Run on 2026-12-09 from the `main` tree at 0.3.x, Node 24.14.1 on Windows,
local SSD, SQLite WAL. The live importers were called with `--dry-run`, so
nothing was written to the register.

## Live sources

| Source | Requested | Notices | Aliases | Skipped | Notes |
| --- | ---: | ---: | ---: | ---: | --- |
| PubMed | 200 | 198 | 0 | 2 | Two Retraction Notice records had no `RetractionOf` link; skipped rather than guessed. |
| Europe PMC | 100 | 98 | 100 | 0 | `Retraction of` records produce dated notices; the same records also yield PMID–DOI aliases. |
| Crossref | 100 | 101 | 0 | 0 | One work can point at more than one target; every update-to was imported. |
| OpenAlex | 100 | 0 | 86 | 14 | Alias-only by design; 14 works had no usable DOI+PMID pair. |

These are shape checks, not a recall claim. The real 1,050-case gold set is in
[`evaluation.md`](evaluation.md).

## SQLite benchmark

Synthetic unique retraction notices, `SqliteRegister.recordMany` in batches of
1,000, then the real `checkSources` path with 100 identifiers:

| Metric | 200,000 notices |
| --- | ---: |
| Record time | 482.5 s (~414 notices/s) |
| Database size (db + WAL) | 166.7 MB |
| check p50 | 2.82 ms |
| check p95 | 5.52 ms |
| check p99 | 14.87 ms |
| check max | 14.87 ms |

The handoff's aspirational target was a p99 below 5 ms. Multi-row INSERT
chunks and `PRAGMA synchronous=NORMAL` improved p50/p95, but the measured p99
is still about 15 ms for 100 identifiers at 200k notices. The import path is
also still around 414 notices/s; a full 68k Retraction Watch rebuild is a few
minutes. Candidate follow-ups: larger multi-row statements within SQLite's
bind limit, a covering read query that avoids fetching the full JSON body until
a verdict needs it, and a persistent read connection. None of these change the
data model.

## Reproduce

```bash
npm run build
node dist/test/eval/real.js /path/to/retraction_watch.csv .recant/eval
npm run bench:sqlite -- 200000 100
```
