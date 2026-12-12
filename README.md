# Recant

**A shared register of scholarly retractions, corrections and expressions of concern that AI agents check before they cite a source. Fact-check notices can be recorded by hand. Local SQLite by default, with optional JSONL and OriginTrail DKG V10 backends.**

```bash
npm install -g @opendkg/recant
```

Or run without installing globally:

```bash
npx -y @opendkg/recant check 10.5555/orig.0001
```

> [!NOTE]
> **Status: beta, v0.4.2 on npm (`@opendkg/recant`), listed on [opendkg.org/apps](https://opendkg.org/apps/).** The core library, CLI, 5 scholarly importers, incremental sync, signed snapshots, SQLite backend and read-only MCP server are covered by 145 automated tests. The DKG backend has only been tested against a mock node, not a live DKG V10 node. See [Roadmap](docs/roadmap.md).
>
> **Upgrading from 0.2.x:** SQLite is the default when `node:sqlite` is available (Node 24+). An existing `.recant/notices.jsonl` is not silently shadowed: set `RECANT_BACKEND=local`, or copy it with `RECANT_BACKEND=sqlite recant import local .recant/notices.jsonl`.
>
> **Upgrading from 0.1.0:** Notice ids changed to include the issuer id. Delete `.recant/` and re-import your sources; old DKG Knowledge Assets without an issuer id are rejected.

---

## The problem

Papers get retracted, news stories get corrected, and viral claims get debunked. The original keeps circulating anyway. People still cite retracted papers for years afterwards, and AI agents make this worse: they cite whatever they find or remember, and they have no quick way to ask "has this source been pulled?"

The facts are public but scattered. Publishers post retraction notices, Retraction Watch tracks retractions, biomedical indexes flag withdrawn works, and fact-checkers publish ratings. No single place records what has happened to a source in a form that machines can query and that no single party controls.

## The idea

Recant is an **append-only register of notices** about sources. A notice is a dated, evidenced statement that something happened to a source: it was retracted, corrected, flagged, withdrawn, reinstated, or rated by a fact-checker.

- **Keyed by the source.** DOIs, arXiv ids, PubMed ids, publisher landing pages and URLs are normalised to canonical IRIs (`doi:10.1/X`, `https://dx.doi.org/10.1/x` and `10.1/x.` resolve to the same subject), with typed `same-work` alias expansion (`DOI ↔ PMID`).
- **Evidence required.** Every notice must link to the official notice: the retraction DOI, the publisher's page, or the fact-check article. Recant records who said what, with a link to it. It does not decide what is true.
- **Append-only.** Nothing is edited or deleted. A reinstatement is recorded as a new notice that changes the verdict. The full history stays visible and auditable via `recant explain`.
- **Observations, not collisions.** A notice id includes the issuer id, so two issuers recording the same retraction are two observations instead of a fight over one row. Observations that share the notice's own DOI (or, without one, its date) form one event, and corroboration counts independent source families.
- **Scoped trust, not claimed titles.** Authority comes from a local trust registry keyed by issuer id and scoped to a DOI prefix, an ISSN or `global`. Only a registered `tier-1` issuer inside its scope can produce `do-not-cite`. Unregistered or out-of-scope issuers are capped at `caution`.
- **Built for agents.** A read-only stdio MCP server exposes `check_sources` with template-only output (no raw notice free text or untrusted issuer names leak into an agent's context).

### Why the DKG

The register is only useful if many independent parties (publishers, fact-checkers, librarians, community curators) can write to it, and none of them can quietly rewrite or remove someone else's record. That is the case for a shared, tamper-evident knowledge graph over a database run by one organisation. On the OriginTrail DKG, each notice becomes a Knowledge Asset in a shared Context Graph. Any node in the graph can query it, and the provenance of each notice can be checked.

### Honest limits

- **Cold start and scope.** Recant ships with 5 scholarly importers (Retraction Watch CSV, PubMed, Europe PMC, Crossref and OpenAlex). Scholarly retractions are covered today; news corrections and fact-checks still require manual or third-party ingestion. Check each upstream dataset's current terms before bulk republishing it.
- **"No notices" does not mean "verified".** The register only knows about problems that someone has recorded. The verdict for an unknown source is `not-in-register`, never `ok`.
- **DKG persistence.** The optional DKG backend currently shares notices to DKG **Shared Working Memory** (replicated across peers, limited lifetime) and has only been tested against a mock node. Publishing to on-chain **Verifiable Memory** is the first item under "Next" in the [roadmap](docs/roadmap.md).
- **Who may write.** Any node in a DKG Context Graph can record a notice; the local trust registry decides what your installation treats as authoritative. There is no shared key registry yet, so two installations with different trust files can give different verdicts on the same source. For offline distribution, `recant snapshot` produces SHA-256 manifests with optional Ed25519 detached signatures.

## How it fits with other OpenDKG work

- **[Source-Watch](https://github.com/OpenDKG/Source-Watch)** watches the pages you cite and tells you when their wording drifts or they disappear. Recant answers a different question: **has the source been formally retracted, corrected or debunked?**
- **DKG-Wiki (`createRecantModule`)**: Recant exports a library-only, read-only adapter so a Workspace MCP hub can call `checkSources` in-process without running a second daemon.

## Architecture

```mermaid
flowchart LR
  subgraph Writers
    IMP["Scholarly importers<br/>(Retraction Watch · PubMed · Europe PMC · Crossref · OpenAlex)"]
    CLI["Manual notices<br/>(recant add)"]
  end
  subgraph Recant
    N["Notice & Aliases<br/>validate · canonical IRI · event key"]
    REG{{"Register<br/>append-only"}}
    TR["Local Trust Registry<br/>tier + DOI/ISSN/global scope"]
    V["Verdict engine<br/>chronological replay · tier precedence"]
  end
  subgraph Backends
    S[("SQLite (default, Node 24+)")]
    L[("Local JSONL fallback")]
    D[("OriginTrail DKG V10<br/>Context Graph (optional)")]
  end
  A["AI agent<br/>(MCP: check_sources, template-only)"]
  IMP --> N
  CLI --> N
  N --> REG
  REG --> S
  REG --> L
  REG --> D
  TR --> V
  A -->|"draft answer / IDs"| V
  V -->|"lookup + alias expansion"| REG
  V -->|"do-not-cite / caution / ..."| A
```

Verdicts:

| Verdict | Meaning |
| --- | --- |
| `do-not-cite` | Retracted or withdrawn, per a registered `tier-1` issuer inside its scope. |
| `caution` | Expression of concern, correction, a fact-check rated false or misleading, a retraction from an unregistered or out-of-scope issuer, or a dispute between equal-weight sources. If a corrected version is known, `citeInstead` points to it. |
| `no-active-notice` | There were notices, but none is in effect now (for example the source was reinstated, or a later fact-check rated it true). |
| `not-in-register` | Nothing recorded. This is not a clean bill of health. |

## Quick start

Requires **Node.js 22+** (SQLite is the default backend on **Node 24+** where `node:sqlite` is available; JSONL is the fallback and can be forced with `RECANT_BACKEND=local`).

### 1. Install and run a check

```bash
npm install -g @opendkg/recant

# Record a retraction and register its issuer as trusted (tier-1 inside scope -> do-not-cite)
recant add --subject 10.5555/orig.0001 --kind retraction --date 2024-01-10 \
  --evidence https://doi.org/10.5555/orig.0001.notice \
  --issuer publisher --issuer-id issuer:example --issuer-name "Example Publisher"
recant trust add issuer:example --tier tier-1 --scope global --name "Example Publisher"

# Check a DOI or pipe a draft answer on stdin (exits 1 if any source is do-not-cite)
recant check 10.5555/orig.0001
```

Output:

```
[DO NOT CITE] doi:10.5555/orig.0001
    Retracted on 2024-01-10 per Example Publisher. Evidence: https://doi.org/10.5555/orig.0001.notice
```

### 2. Import scholarly sources and sync incrementally

Trust an importer before checking if you want its retractions to produce `do-not-cite` (otherwise they stay unverified `caution`):

```bash
recant trust add importer:retraction-watch --tier tier-1 --scope global --name "Retraction Watch"
recant trust add importer:pubmed --tier tier-1 --scope global --name "PubMed"
recant trust add importer:crossref --tier tier-1 --scope global --name "Crossref"

# Import from Retraction Watch CSV or live scholarly APIs (add --fixture <file> for offline fixtures)
recant import retraction-watch retraction_watch.csv
recant import pubmed --limit 100
recant import europepmc --limit 100
recant import crossref --limit 100
recant import openalex --limit 100

# Incremental sync with persisted cursors, run logs and quarantine tracking
recant sync pubmed --since 2026-12-01
recant sync retraction-watch --file retraction_watch.csv
recant sync status

# Explain how a verdict was reached (including cleared notices, aliases and scope checks)
recant explain 10.5555/orig.0001

# Validate local store format, trust registry, identity and counts
recant doctor
```

### 3. Signed offline snapshots (JSONL backend)

Snapshots produce SHA-256 manifests over the local JSONL store and alias files, with optional Ed25519 detached signatures:

```bash
recant snapshot keygen --out .recant/keys
RECANT_BACKEND=local recant snapshot --out snapshots/ --sign-key .recant/keys/snapshot-private.pem
recant snapshot verify snapshots/manifest.json --public-key .recant/keys/snapshot-public.pem
```

### 4. Trust and manual notices

Authority is local and explicit:

```bash
recant trust add importer:retraction-watch --tier tier-1 --scope global --name "Retraction Watch"
recant trust add 10.1038-press --tier tier-1 --scope doi:10.1038
recant trust add 0140-6736-press --tier tier-1 --scope issn:0140-6736
recant trust list
```

- `tier-1` inside scope is the only tier that produces `do-not-cite`.
- `tier-2` is verified (`caution`), `tier-3` is community, `tier-0` is advisory.
- An unregistered issuer, or one outside its scope, is treated as unverified (`caution` with `outOfScope`).
- Without `--issuer-id`, `recant add` uses a generated `local:<uuid>` from the identity file next to the configured store (default `.recant/identity.json`; override with `RECANT_ISSUER_ID`).
- `--issn` lets a journal claim authority for a notice whose subject DOI belongs to that journal.

### 5. Use it from an AI agent (MCP)

Drop this into your MCP client config (see also [examples/mcp-config.json](examples/mcp-config.json)):

```json
{
  "mcpServers": {
    "recant": {
      "command": "npx",
      "args": ["-y", "@opendkg/recant", "mcp"],
      "env": {
        "RECANT_DB": "/path/to/.recant/notices.sqlite"
      }
    }
  }
}
```

When `RECANT_TRUST` is not set, trust defaults to `trust.json` next to `RECANT_DB` (or `RECANT_STORE`), and the MCP server reloads trust on each call so newly trusted issuers take effect immediately.

- **Read-only by design:** the server exposes only `check_sources` (`text` or `identifiers`). Agents cannot write notices through MCP.
- **Prompt-injection firewall:** MCP output is strictly template-only. Raw notice `reason` text and untrusted payload `issuer.name` strings are never returned to the model; evidence URLs must be public `https://` links, and tier-1/tier-2 display names come from the local trust registry.

## Evaluation and performance

Every verdict carries `coverage` metadata (`sources`, per-source `sourceSync`, `lastSyncedAt`, `entityType`, `venueInCoverage`, `outOfScope`) and an explain trace.
- Gold-set evaluation (1,050 cases): [docs/evaluation.md](docs/evaluation.md)
- SQLite scale and live-source benchmarks: [docs/performance.md](docs/performance.md)

## Configuration and DKG backend

| Variable | Default | Purpose |
| --- | --- | --- |
| `RECANT_BACKEND` | `sqlite` when `node:sqlite` is available, else `local` | `sqlite`, `local` or `dkg` |
| `RECANT_DB` | `.recant/notices.sqlite` | SQLite register file (default backend on Node 24+) |
| `RECANT_STORE` | `.recant/notices.jsonl` | Local JSONL register file (`RECANT_BACKEND=local`) |
| `RECANT_TRUST` | `trust.json` next to explicit `RECANT_DB`/`RECANT_STORE`, else `.recant/trust.json` | Local trust registry |
| `RECANT_IDENTITY` | `identity.json` next to explicit `RECANT_DB`/`RECANT_STORE`, else `.recant/identity.json` | Local issuer id for manual notices |
| `RECANT_ISSUER_ID` | — | Override the identity file (CI, shared team identity) |
| `RECANT_SYNC` | `sync` next to explicit store/db, else `.recant/sync` | Sync cursor/runs/quarantine base path (`local` backend) |
| `PUBMED_API_KEY` | — | Optional PubMed E-utilities key (higher rate limit) |
| `OPENALEX_API_KEY` | — | OpenAlex key for live alias enrichment |
| `DKG_URL` | `http://127.0.0.1:9200` | DKG V10 node |
| `DKG_TOKEN` | — | Agent-scoped bearer token (never the node-admin token) |
| `DKG_CONTEXT_GRAPH` | — | Context Graph that holds the register (required for `dkg`) |
| `DKG_AGENT_ADDRESS` | — | Optional agent address |

Defaults follow the register file you configure: setting `RECANT_DB` or `RECANT_STORE` automatically places `trust.json`, `identity.json` (and `sync` for `local`) in the same directory unless overridden. Under `sqlite`, sync tables live inside `RECANT_DB`.

With `RECANT_BACKEND=dkg`, each notice becomes one Knowledge Asset (`recant-notice-<hash>`), written to Working Memory, sealed, and shared to Shared Working Memory; lookups run injection-safe SPARQL queries. See [docs/design.md](docs/design.md).

## Library

```ts
import { checkSources, registerFromEnv, trustFromEnv } from '@opendkg/recant';

const register = registerFromEnv();
const trust = await trustFromEnv();
const result = await checkSources(register, { text: draftAnswer }, { trust });
for (const r of result.results) console.log(r.verdict, r.input.value, r.summary);
```

`computeVerdict` takes the same `trust` input (with no registry, every issuer is unverified by default). `createRecantModule({ register, trust })` provides the read-only, in-process DKG-Wiki adapter.

## From source (contributors)

```bash
git clone https://github.com/OpenDKG/recant.git
cd recant
npm install
npm test

# Try against the bundled Retraction Watch sample fixture:
node dist/src/cli.js trust add importer:retraction-watch --tier tier-1 --scope global --name "Retraction Watch"
node dist/src/cli.js import retraction-watch test/fixtures/retraction-watch-sample.csv
echo "As shown in doi:10.5555/orig.0001" | node dist/src/cli.js check
```

## Project layout

```
src/
  types.ts            data model
  identifiers.ts      DOI / arXiv / PMID / URL parsing and canonical IRIs
  notice.ts           validation, issuer ids, notice ids and event keys
  trust.ts            local trust registry, tiers and scopes
  identity.ts         local issuer identity for manual notices
  config.ts           env-driven backend and state-directory resolution
  verdict.ts          chronological verdict engine with tier precedence
  rdf.ts              notice <-> RDF quads, injection-safe SPARQL
  dkg.ts              minimal DKG V10 HTTP client
  register.ts         LocalRegister (JSONL), DkgRegister, batch writes and alias storage
  sqlite.ts           SQLite backend (default when node:sqlite is available, WAL)
  check.ts            scan text, look up, format
  explain.ts          verdict trace and recant explain
  doctor.ts           local format and count checks
  snapshot.ts         SHA-256 snapshot manifest with optional Ed25519 detached signatures
  sync.ts             cursors, ingest runs, quarantine, since-aware runSync
  workspace.ts        library-only DKG-Wiki adapter
  mcp.ts              stdio MCP server (read-only, template-only)
  cli.ts              recant CLI
  importers/          CSV, Retraction Watch, PubMed, Europe PMC, Crossref, OpenAlex
examples/
  mcp-config.json     ready-to-use MCP client configuration
test/
  eval/               gold-set harness and synthetic cases
  bench/              SQLite scale benchmarks
docs/
  brief.md            OpenDKG project brief
  design.md           data model, RDF mapping, trust model
  evaluation.md       1,050-case gold-set results
  performance.md      scale and live-source timings
  roadmap.md          what's next
```

## Origins and credits

Recant was created by [hottogo](https://github.com/hottogo) (OpenDKG community), who wrote the original brief, design and v0.1.0 prototype. Trust hardening, SQLite, scholarly importers, sync, snapshots and releases `v0.1.1–v0.4.2` were implemented by [a-51-50](https://github.com/a-51-50).

## Contributing

Contributions follow the OpenDKG organisation defaults in [OpenDKG/.github](https://github.com/OpenDKG/.github): the Contributor Agreement, DCO sign-off (`git commit -s`), and pull requests reviewed by a maintainer. Please open an issue before starting large changes.

## License

[Apache-2.0](LICENSE). See [NOTICE](NOTICE).
