# Roadmap

Rough order. Each item should become a GitHub issue before work starts.

## Shipped in 0.1.1: trust and correctness

- [x] Issuer identity in the notice id; observations are separate from the event.
- [x] Local trust registry with tiers and DOI-prefix / ISSN / global scopes.
- [x] Chronological replay, tier precedence, and explicit `disputed` verdicts.
- [x] Template-only MCP output with registry display names and validated evidence URLs.
- [x] Streaming Retraction Watch import, URLS evidence fallback, and typed DOI–PMID aliases.
- [x] Register and alias reload without restarting the MCP server.

## Shipped in 0.2.0 to 0.4.2: local data layer

- [x] Opt-in SQLite backend (`RECANT_BACKEND=sqlite`, `node:sqlite`, WAL) with its own format version.
- [x] SQLite as the default where `node:sqlite` is available, JSONL fallback, batch writes and `recant import local` for existing JSONL stores.
- [x] Incremental sync: per-source cursors, `ingest_runs`, `quarantine`, `--since` and a Retraction Watch file cursor.
- [x] PubMed, Europe PMC, Crossref and OpenAlex importers with injectable fetch and fixture tests.
- [x] `recant explain`, coverage metadata, `recant doctor` and `recant snapshot`.
- [x] Ed25519 detached snapshot signatures: keygen, sign and verify with an embedded or pinned public key; evidence-kit stays a DKG KA verifier.
- [x] Per-source coverage freshness: `sourceSync` with last sync and cursor from the sync store.
- [x] Gold-set harness with a synthetic set and CSV export.
- [x] Library-only DKG-Wiki adapter (`createRecantModule`).
- [x] Live API smoke validation against PubMed, Europe PMC, Crossref and OpenAlex at `--limit 2`.
- [x] Live shape validation at 100–200 records per source and a 200k SQLite benchmark; see [performance.md](performance.md).
- [x] Further SQLite read-path optimization: warm p99 3.84 ms, cold first check 8.53 ms at 200k/100 identifiers.
- [x] The real 500 retractions + 500 controls + 50 adversarial gold set, run locally; see [evaluation.md](evaluation.md).

## Next: make it real on the DKG

- [ ] Run against a live DKG V10 node and fix whatever the mock missed (response shapes, query view, share recovery jobs).
- [ ] Publish sealed notices to **Verifiable Memory** so they are permanent and anchored on chain, and record the UAL on each notice. Until then the register is replicated but not immutable.
- [ ] Batch import: many notices per Knowledge Asset, sized against the Shared Working Memory payload limit measured on the live node, so that a full Retraction Watch import is affordable.
- [ ] Local cache in front of the DKG backend for fast repeated checks.
- [ ] Alias links on the DKG backend (local JSONL and SQLite support them).

## Later: trust across installations

- [ ] Signed issuer attestations (DID / Verifiable Credentials), so a "publisher" notice can be checked against the publisher's key.
- [ ] A curator allowlist per Context Graph, plus a separate low-weight community graph.
- [ ] A dispute workflow that links a counter-notice to the notice it disputes. Recant surfaces `disputed` today; it does not yet store the link.

## Later: coverage beyond scholarly retractions

- [ ] A fact-check submission path with an explicit curator step. ClaimReview is not a reliable bulk feed: Google is phasing it out of Search and a late-2026 crawl found almost no sites publishing it.
- [ ] News corrections: parse correction notes from publishers that mark them up.
- [ ] A Crossref Crossmark updates importer (corrections and retractions registered by publishers).

## Integrations

- [ ] DKG-Wiki imports `createRecantModule` and registers `check_sources` in its existing MCP hub.
- [ ] DKG-Sidekick panel for the register.
- [ ] axiom-mcp-guard inspects the read-only `check_sources` result.
- [ ] Source-Watch calls `check_sources` during scans.
- [ ] A DKG Swarm listing so agents can find the register.
- [ ] A browser extension badge on DOI links (later).

## Open questions

- Should arXiv notices apply per version? (They are version-less today.)
- Should `not-in-register` responses include whether the identifier resolved at all?
- Incentives: is a TRAC-rewarded curation paranet worth the moderation burden?
