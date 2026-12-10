# Recant design

## Notice

| Field | Required | Notes |
| --- | --- | --- |
| `id` | yes | `urn:recant:notice:<sha256(subject, kind, date, evidenceUrl, issuer.id)[0:32]>`. One observation of a notice. |
| `subject` | yes | Canonical IRI of the source (see below). |
| `kind` | yes | `retraction`, `correction`, `expression-of-concern`, `withdrawal`, `reinstatement`, `fact-check` |
| `date` | yes | `YYYY-MM-DD` the notice took effect. |
| `evidenceUrl` | yes | Link to the official notice. A notice without evidence is rejected. |
| `noticeDoi` | no | DOI of the notice itself (Retraction Watch `RetractionDOI`). Defaults to a DOI `evidenceUrl`. |
| `issuer.kind` | yes | `publisher`, `journal`, `author`, `fact-checker`, `registry-import`, `community` |
| `issuer.id` | yes | Stable identity: `importer:<source>` or `local:<uuid>`. Part of the id. |
| `issuer.name` | no | Display text, never sent to an agent. |
| `subjectIssn` | no | Journal ISSN, used for `issn:` trust scope. |
| `reason` | no | Plain text, at most 500 characters. Local-only: never sent over MCP. |
| `rating` | fact-check only | `false`, `misleading`, `mixed`, `true` |
| `replacement` | no | Canonical IRI of the corrected or replacing version. |
| `reinstates` | no | Notice ids this reinstatement explicitly clears (max 100). |
| `importSource` | no | e.g. `retraction-watch`. |
| `recordedBy`, `recordedAt` | `recordedAt` yes | Who recorded it in Recant, and when. Not part of the id or the replay order. |

## Observations and events

The id identifies an **observation**: which issuer said what, where they read it. Two issuers recording the same retraction are two observations, not a collision, so an authoritative record cannot be suppressed by whoever writes first. On an id collision the register keeps the strongest observation (by claimed issuer kind) in either write order.

Observations are grouped into an **event** by:

```
event key = (canonical subject, kind, noticeDoi ?? date)
```

`evidenceUrl` is an attribute of the observation, never part of the event. Retraction Watch reporting a notice with a PubMed evidence URL and Crossref reporting it with a DOI evidence URL collapse into one event when they share the notice DOI. Corroboration counts **independent source families**, not rows: Retraction Watch and Crossref are one family because Crossref carries the Retraction Watch data.

The local store is format 1 (`{"recantStoreVersion":1}` as the first line). v0.1.0 stores are not migrated: ids changed, and there is no safe way to invent an issuer. They are rejected with a delete-and-re-import message.

## Canonical identifiers

| Input | Canonical IRI |
| --- | --- |
| `10.5555/ABC`, `doi:10.5555/abc`, `https://dx.doi.org/10.5555/ABC` | `https://doi.org/10.5555/abc` (DOIs are case-insensitive) |
| `arXiv:2101.01234v3`, `https://arxiv.org/pdf/2101.01234v2` | `https://arxiv.org/abs/2101.01234` (version dropped) |
| `PMID: 00123456`, PubMed URL | `https://pubmed.ncbi.nlm.nih.gov/123456/` |
| A known publisher landing page with a DOI in its path | the DOI IRI, with `%2F` decoded and `/full`, `/pdf`, ... stripped |
| Any other http(s) URL | https, lower-case host without `www.`, no fragment, no tracking parameters, sorted query, no trailing slash |

Characters that could break out of an IRI in SPARQL (space, `<`, `>`, `"`, `{`, `}`, `|`, `\`, `^`, backtick) are percent-encoded. Any IRI that still contains one is refused, never escaped. That is what makes the lookup query safe from SPARQL injection.

Dropping arXiv versions is a judgement call: a withdrawal of one version usually matters to anyone citing any version. Per-version notices are an open question.

## Verdict rules

Notices for a subject are replayed in `(date, id)` order. `recordedAt` is local and never decides a verdict, so two peers with the same notices reach the same answer.

Authority is resolved from the local trust registry at decision time, not from the claimed `issuer.kind`:

- an entry has a tier and scopes (`global`, `doi:<prefix>`, `issn:<issn>`);
- an unregistered issuer, or one outside its registered scope, is treated as an effective tier-3 observation: caution, with `outOfScope: true`;
- tier-1 inside scope is the only authority that produces `do-not-cite`;
- tier-2 is verified but caution; tier-3 is community; tier-0 is advisory.

Replay:

- `retraction` and `withdrawal` become active retractions.
- `reinstatement` clears only the latest preceding retraction and expression of concern from the **same issuer**. It may instead name notice ids in `reinstates`, which clears exactly those notices across issuers.
- `expression-of-concern` and `correction` become active cautions.
- `fact-check` rated `false` or `misleading` is a negative finding; a later `mixed` or `true` rating clears it.

Then:

1. Active retractions: take the highest effective tier, then the latest date and id. Tier-1 in scope → `do-not-cite`; otherwise `caution`.
2. If an active reinstatement of the same effective tier, from a different issuer, could not clear that retraction, the result is `caution` with `disputed: true` and every evidence link.
3. Any active concern, negative fact-check or correction → `caution`, with `citeInstead` if a notice gave a replacement.
4. Notices exist but none is active → `no-active-notice`.
5. No notices → `not-in-register`.

`no-active-notice` and `not-in-register` are deliberately not called "safe" or "verified".

## Trust model

The trust registry is a local file (`RECANT_TRUST`, default `trust.json` next to an explicitly configured `RECANT_STORE`/`RECANT_DB`, else `.recant/trust.json`):

```json
{
  "version": 1,
  "entries": [
    { "issuerId": "importer:retraction-watch", "tier": "tier-1", "scopes": ["global"], "name": "Retraction Watch" }
  ]
}
```

`recant trust add <issuerId> --tier <tier> [--scope ...] [--name ...]` writes it; `recant trust list` reads it. An omitted scope defaults to `global`.

There is still no key registry in v0.1.1: a remote writer can claim any issuer id. The registry is the boundary of what **this installation** trusts, not proof of who wrote a notice. Signed issuer attestations and a curator allowlist remain roadmap work. Manual `recant add` warns on stderr when its issuer is unregistered and the verdict stays caution.

## RDF mapping

Each notice is one Knowledge Asset. The subject of every triple is the notice id.

| Predicate | Object |
| --- | --- |
| `rdf:type` | `recant:Notice` |
| `recant:about` | subject IRI |
| `recant:kind` | literal |
| `schema:datePublished` | literal `YYYY-MM-DD` |
| `prov:wasDerivedFrom` | evidence IRI |
| `recant:issuerKind` | literal |
| `recant:issuerId` | literal |
| `recant:noticeDoi` | literal DOI |
| `recant:subjectIssn` | literal ISSN |
| `recant:reinstates` | JSON array literal of notice ids |
| `schema:publisher` | issuer name literal (display only; MCP uses the registry) |
| `schema:description` | reason literal (local only; never MCP) |
| `recant:rating` | literal |
| `recant:replacement` | replacement IRI |
| `recant:importSource` | literal |
| `prov:wasAttributedTo` | recorder literal |
| `prov:generatedAtTime` | literal ISO timestamp |

`recant:` = `https://opendkg.org/ns/recant#` (provisional; not yet published as a vocabulary).

`recant:reinstates` is stored as one JSON-array literal so a notice with several links still produces one SPARQL row.

## Reading from untrusted nodes

Query rows come from other people's nodes. Each row is run back through `createNotice`, so the same validation applies, and its id is recomputed from its content, including `issuer.id`. A row whose stored id does not match is dropped, as is a row with no `issuerId`. A node can therefore not alter the kind, date, subject, evidence or issuer of an existing notice without the change showing up as a different observation.

v0.1.0 Knowledge Assets have no `recant:issuerId` and are rejected by the recompute. There is no migration; delete the Context Graph data and re-import.

## v0.2 development (night-shift branch)

These are local, tested capabilities. They do not change the RDF mapping or the DKG routes.

### Coverage and explain

Every `SourceVerdict` carries `coverage`: the backend plus import sources that contributed, a `sourceSync` entry per synced source with its last sync and cursor, the newest `lastSyncedAt`, `entityType`, `venueInCoverage` (false for an arbitrary URL) and `outOfScope`. The check reads the injected sync store; without one it falls back to the store mtime. `recant explain <identifier>` adds a `trace` with every notice considered, its effect (`active`, `cleared`, `superseded`, `recorded`), the reinstatement that cleared it, the alias hop and the effective trust tier.

### Backends

SQLite is the default when `node:sqlite` is available; `RECANT_BACKEND=local` selects JSONL and is the automatic fallback on Node builds without the module. An unset backend with an existing `.recant/notices.jsonl` and no SQLite file is refused with a copy instruction: `RECANT_BACKEND=sqlite recant import local .recant/notices.jsonl`. The copy validates the JSONL format and carries its alias file into the selected backend; it is not the forbidden v0.1.0 migrate command.

`RECANT_BACKEND=sqlite` uses `RECANT_DB` (default `.recant/notices.sqlite`) through a lazily loaded `node:sqlite` `DatabaseSync`: full notices are stored as JSON in `body` with indexed subject/issuer columns, aliases have their own table, and WAL is enabled. The schema version lives in `meta`; an unknown version is rejected with the delete-and-re-import rule. `recordMany` writes a batch in one transaction; `recordAll` uses it when present and otherwise falls back to per-record writes.

### Incremental sync

`recant sync <source>` uses a per-source cursor from `SyncStore`: local files at the `RECANT_SYNC` base path (`<base>.json`, `<base>.runs.jsonl`, `<base>.quarantine.jsonl`; derived next to an explicit store/db when unset), or SQLite `sync_cursors`, `ingest_runs` and `quarantine` tables. Each run records start/finish, cursor before/after, notice/alias/quarantine counts and an error when the importer fails.

API cursors map to the source's own filter: PubMed `datetype=edat` with mindate/maxdate, Europe PMC `FIRST_PDATE`, Crossref `from-created-date`, OpenAlex `from_updated_date`. Retraction Watch is a file, so its cursor is `mtimeMs:size`; an unchanged file is skipped unless `--force`. `--limit` deliberately leaves the cursor unchanged so the next run continues; `--dry-run` writes no cursor, run or quarantine. The quarantine log stores only the record number and reason, never the source row.

### Importers

- **Retraction Watch**: streamed CSV, URLS evidence fallback, DOI–PMID aliases.
- **PubMed**: E-utilities `Retraction Notice` via `CommentsCorrections RefType="RetractionOf"`; a `Retracted Publication` is only used when its notice is in the same batch, so the paper date never becomes the notice date.
- **Europe PMC**: `Retraction of` records become dated notices; `Retraction in` and mixed records provide PMID–DOI aliases, never an invented notice date.
- **Crossref**: `update-to` notice records; update types are normalised and an unknown value throws.
- **OpenAlex**: alias enrichment and pulled-work count with `include_pulled=true`; never a notice, because `is_retracted` collapses kinds.

All importers accept an injected `fetch`, and every test uses fixtures. Live calls are an explicit CLI action.

### Evaluation and release aids

`test/eval/` replays a JSON case set through `computeVerdict` and reports precision, recall and false-positive rate; the synthetic set covers every verdict path. `recant doctor` checks local formats and counts. `recant snapshot --out <dir>` writes a manifest with counts and SHA-256 hashes of the notice and alias files; `--sign-key` adds an Ed25519 detached signature over the exact manifest bytes, `recant snapshot keygen` creates the key pair and `recant snapshot verify` checks it with the embedded or a pinned `--public-key`. Pin the key out-of-band; a self-contained signature is tamper-evident but not authentic without a trusted key. Evidence-kit is a DKG Knowledge Asset verifier, not a manifest signer, and remains the tool for KA roots.

`createRecantModule` is the read-only DKG-Wiki entry point: it imports `checkSources` directly and exposes a descriptor with `check_sources` only. There is no second MCP server and no write path.

Remaining external work: live DKG read graphs and async jobs, Verifiable Memory/TRAC publishing, evidence-kit signing, the DKG-Wiki/Sidekick/axiom-mcp-guard wiring, live API validation, and the real 500 + 500 + 50 gold set.
