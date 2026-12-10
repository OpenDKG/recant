# Recant

**A shared register of retractions, corrections, expressions of concern and fact-checks that AI agents check before they cite a source. Optional OriginTrail DKG V10 backend.**

> [!NOTE]
> **Status: Idea / Working Draft — current release is 0.4.1 on npm as `@opendkg/recant`.** This is a community proposal for [OpenDKG](https://github.com/OpenDKG). The founders have not reviewed or adopted it. The core library, CLI, importers and MCP server work and are covered by 142 automated tests. The DKG backend has only been tested against a mock node, not a live DKG V10 node. See [Roadmap](docs/roadmap.md).
>
> **Upgrading from 0.2.x:** SQLite is the default when `node:sqlite` is available. An existing `.recant/notices.jsonl` is not silently shadowed: set `RECANT_BACKEND=local`, or copy it with `RECANT_BACKEND=sqlite recant import local .recant/notices.jsonl`.
>
> **Upgrading from 0.1.0:** notice ids changed. Delete `.recant/` and re-import your sources; old DKG Knowledge Assets without an issuer id are rejected.

---

## The problem

Papers get retracted, news stories get corrected, and viral claims get debunked. The original keeps circulating anyway. People still cite retracted papers for years afterwards, and AI agents make this worse: they cite whatever they find or remember, and they have no quick way to ask "has this source been pulled?"

The facts are public but scattered. Publishers post retraction notices, Retraction Watch tracks retractions, fact-checkers publish ratings, and newsrooms append corrections. No single place records what has happened to a source in a form that machines can query and that no single party controls.

## The idea

Recant is an **append-only register of notices** about sources. A notice is a dated, evidenced statement that something happened to a source: it was retracted, corrected, flagged, withdrawn, reinstated, or rated by a fact-checker.

- **Keyed by the source.** DOIs, arXiv ids, PubMed ids and URLs are normalised to a single canonical IRI. `doi:10.1/X`, `https://dx.doi.org/10.1/x` and `10.1/x.` therefore all resolve to the same subject.
- **Evidence required.** Every notice must link to the official notice: the retraction DOI, the publisher's page, or the fact-check article. Recant records who said what, with a link to it. It does not decide what is true.
- **Append-only.** Nothing is edited or deleted. A reinstatement is recorded as a new notice that changes the verdict. The full history stays visible.
- **Observations, not collisions.** A notice id includes the issuer id, so two issuers recording the same retraction are two observations instead of a fight over one row. Observations that share the notice's own DOI (or, without one, its date) form one event, and corroboration counts independent source families.
- **Scoped trust, not claimed titles.** Authority comes from a local trust registry keyed by issuer id and scoped to a DOI prefix, an ISSN or global. A tier-1 issuer inside its scope can produce `do-not-cite`. An unregistered or out-of-scope issuer is unverified and capped at `caution`.
- **Built for agents.** An MCP server exposes one read-only tool, `check_sources`. An agent passes in its draft answer and gets back a verdict for every source in it.

### Why the DKG

The register is only useful if many independent parties (publishers, fact-checkers, librarians, community curators) can write to it, and none of them can quietly rewrite or remove someone else's record. That is the case for a shared, tamper-evident knowledge graph over a database run by one organisation. On the OriginTrail DKG, each notice becomes a Knowledge Asset in a shared Context Graph. Any node in the graph can query it, and the provenance of each notice can be checked.

### Honest limits

- **Cold start is the real risk.** Nobody has to publish to Recant. v0.1.1 seeds the register from the [Retraction Watch database](https://gitlab.com/crossref/retraction-watch-data), which Crossref makes openly available. That covers scholarly retractions only. News corrections and fact-checks still need someone to bring them in. Check the dataset's current terms before bulk republishing it.
- **"No notices" does not mean "verified".** The register only knows about problems that someone has recorded. The verdict for an unknown source is `not-in-register`, never `ok`.
- **Not yet immutable.** v0.1.1 shares notices to DKG **Shared Working Memory**, which is replicated across peers but has a limited lifetime. Publishing to **Verifiable Memory** (the on-chain, permanent layer) is the first roadmap item.
- **Who may write.** Any node in the Context Graph can record a notice. v0.1.1 has no key registry, so a remote writer can still claim any issuer id; the local trust registry decides what this installation treats as authoritative. Signed issuer attestations and a curator allowlist are on the roadmap.

## How it fits with other OpenDKG work

[Source-Watch](https://github.com/OpenDKG/Source-Watch) watches the pages you cite and tells you when their wording drifts or they disappear. Recant answers a different question: **has the source been formally retracted, corrected or debunked?** The two are complementary, and Source-Watch could call Recant's `check_sources` while it scans.

## Architecture

```mermaid
flowchart LR
  subgraph Writers
    RW["Retraction Watch CSV<br/>(importer)"]
    P["Publisher / journal / fact-checker<br/>(recant add)"]
    C["Community curator<br/>(recant add, low weight)"]
  end
  subgraph Recant
    N["Notice<br/>validate · canonical IRI · hash id"]
    REG{{"Register<br/>append-only"}}
    V["Verdict engine<br/>replay notices oldest first"]
  end
  subgraph Backends
    L[("Local JSONL file")]
    D[("OriginTrail DKG V10<br/>Context Graph")]
  end
  A["AI agent<br/>(MCP: check_sources)"]
  RW --> N
  P --> N
  C --> N
  N --> REG
  REG --> L
  REG --> D
  A -->|"draft answer"| V
  V -->|"lookup by IRI"| REG
  V -->|"do-not-cite / caution / ..."| A
```

Verdicts:

| Verdict | Meaning |
| --- | --- |
| `do-not-cite` | Retracted or withdrawn, per a registered tier-1 issuer inside its scope. |
| `caution` | Expression of concern, correction, a fact-check rated false or misleading, a retraction from an unregistered or out-of-scope issuer, or a dispute between equal-weight sources. If a corrected version is known, `citeInstead` points to it. |
| `no-active-notice` | There were notices, but none is in effect now (for example the source was reinstated, or a later fact-check rated it true). |
| `not-in-register` | Nothing recorded. This is not a clean bill of health. |

## Quick start

Requires Node.js 22 or later. The SQLite backend requires Node 24+ with `node:sqlite` and is the default where available; JSONL is the fallback (`RECANT_BACKEND=local` forces JSONL).

Install from npm:

```bash
npm install -g @opendkg/recant   # puts `recant` on your PATH
# or, without installing:
npx @opendkg/recant check <text-or-identifiers...>
```

Record a retraction by hand with an explicit issuer id, then trust that issuer (tier-1 inside global scope is the only tier that produces `do-not-cite`):

```bash
recant add --subject 10.5555/orig.0001 --kind retraction --date 2024-01-10 \
  --evidence https://doi.org/10.5555/orig.0001.notice \
  --issuer publisher --issuer-id issuer:example --issuer-name "Example Publisher"
# (add warns on stderr that the issuer is unverified until the next command trusts it)
recant trust add issuer:example --tier tier-1 --scope global --name "Example Publisher"
recant check 10.5555/orig.0001   # prints the verdict below and exits 1
```

```
[DO NOT CITE] doi:10.5555/orig.0001
    Retracted on 2024-01-10 per Example Publisher. Evidence: https://doi.org/10.5555/orig.0001.notice
```

From source (contributors):

```bash
git clone https://github.com/OpenDKG/recant.git
cd recant
npm install
npm test                      # builds, then runs the test suite

# Seed a local register from the sample (or the full Retraction Watch CSV)
# Trust the importer first, or its notices stay unverified (caution).
node dist/src/cli.js trust add importer:retraction-watch --tier tier-1 --scope global --name "Retraction Watch"
node dist/src/cli.js import retraction-watch test/fixtures/retraction-watch-sample.csv

# Record a notice by hand (explicit issuer id; --issuer alone is only the kind,
# and without --issuer-id a new local:<uuid> is generated next to the store (default .recant/identity.json))
node dist/src/cli.js add --subject https://example.com/viral-claim --kind fact-check \
  --rating false --date 2026-11-30 --evidence https://example.org/factcheck/123 \
  --issuer fact-checker --issuer-id issuer:example-fact-checker --issuer-name "Example Fact Check"
# To make it authoritative, register that issuer id first (tier-1/global shown):
# node dist/src/cli.js trust add issuer:example-fact-checker --tier tier-1 --scope global --name "Example Fact Check"

# Check a draft answer (exit code 1 if anything is do-not-cite)
echo "As shown in doi:10.5555/orig.0001 and https://example.com/viral-claim" \
  | node dist/src/cli.js check
```

Output:

```
[DO NOT CITE] doi:10.5555/orig.0001
    Retracted on 2021-03-14 per Retraction Watch (Duplication of Image; Fabrication of Data). Evidence: https://doi.org/10.5555/retract.0001
[CAUTION] url:https://example.com/viral-claim
    Rated "false" by an unverified source on 2026-11-30.
    coverage: issuer authority is out of scope
```

The manual fact-check is unverified until its issuer id is in the trust registry. `recant add` says so on stderr and keeps stdout machine-readable.

### Trust and manual notices

Authority is local and explicit. Register an issuer id with a tier and one or more scopes:

```bash
recant trust add importer:retraction-watch --tier tier-1 --scope global --name "Retraction Watch"
recant trust add 10.1038-press --tier tier-1 --scope doi:10.1038
recant trust add 0140-6736-press --tier tier-1 --scope issn:0140-6736
recant trust list
```

- `tier-1` inside scope is the only tier that produces `do-not-cite`.
- `tier-2` is verified but still caution, `tier-3` is community, `tier-0` is advisory.
- An unregistered issuer, or one outside its scope, is treated as unverified: caution with `outOfScope`.
- Manual notices are recorded under `local:<uuid>` from the identity file next to the configured store (default `.recant/identity.json`; override with `RECANT_ISSUER_ID`). Without a registry entry they are advisory. `--issuer` is only the issuer kind; pass `--issuer-id` to choose the id explicitly instead of generating `local:<uuid>`.
- `--issn` lets a journal claim authority for a notice whose subject DOI belongs to that journal.

### v0.2 data layer

The night-shift branch adds the local v0.2 capabilities:

```bash
# SQLite is the default where node:sqlite is available
node dist/src/cli.js doctor

# Copy an existing JSONL store into the default SQLite backend
node dist/src/cli.js import local .recant/notices.jsonl

# Scholarly importers: live, or from a saved fixture for offline tests
node dist/src/cli.js import pubmed --fixture pubmed.xml
node dist/src/cli.js import europepmc --fixture europepmc.json
node dist/src/cli.js import crossref --fixture crossref.json
node dist/src/cli.js import openalex --fixture openalex.json

# Explain a verdict, including cleared notices and scope decisions
node dist/src/cli.js explain 10.5555/orig.0001

# Incremental sync: cursor, run log and quarantine
node dist/src/cli.js sync pubmed --since 2026-12-01
node dist/src/cli.js sync retraction-watch --file retraction_watch.csv
node dist/src/cli.js sync status

# Signed snapshot: Ed25519 key pair, detached signature, verify with pinned key
node dist/src/cli.js snapshot keygen --out .recant/keys
node dist/src/cli.js snapshot --out snapshots/ --sign-key .recant/keys/snapshot-private.pem
node dist/src/cli.js snapshot verify snapshots/manifest.json --public-key .recant/keys/snapshot-public.pem
```

Every verdict now carries `coverage` (sources, per-source `sourceSync` with
last sync and cursor, lastSyncedAt, entityType, venueInCoverage, outOfScope),
and every retraction carries an explain trace.
The gold-set harness lives in `test/eval/`; the local 1,050-case run is
documented in [docs/evaluation.md](docs/evaluation.md) with 100% precision and
recall. Scale and live-source numbers are in
[docs/performance.md](docs/performance.md). `createRecantModule` is the
library-only DKG-Wiki adapter: no second server, no write tool.

Incremental sync stores one cursor per source, an append-only run log and the
quarantine reason list. `--limit` does not advance the cursor; `--dry-run`
writes nothing; Retraction Watch uses the file's mtime+size as its cursor.

Snapshots are SHA-256 manifests. `--sign-key` adds an Ed25519 detached signature
over the exact manifest bytes; `snapshot verify` accepts the embedded key or a
pinned `--public-key`. Pin the public key out-of-band for authenticity.
Evidence-kit remains a DKG Knowledge Asset verifier, not a manifest signer.

### Use it from an AI agent (MCP)

```json
{
  "mcpServers": {
    "recant": {
      "command": "node",
      "args": ["/path/to/recant/dist/src/cli.js", "mcp"],
      "env": { "RECANT_DB": "/path/to/notices.sqlite", "RECANT_TRUST": "/path/to/trust.json" }
    }
  }
}
```

Trust defaults to `trust.json` next to `RECANT_DB` when `RECANT_TRUST` is not set (see the env table below) — pin it explicitly when the trust registry lives elsewhere, as in this example.

The server offers one read-only tool, `check_sources`, which takes `text` (a draft or reference list) or `identifiers`. Agents cannot write notices through MCP in v0.1. That's deliberate: an agent that could both write and read the register could mark sources it dislikes as retracted.

MCP output is template-only. The server never passes a notice's `reason` or its payload `issuer.name` into an agent's context; evidence links must be https, and a tier-1/tier-2 display name comes from the trust registry, not the notice.

### Use the DKG backend

| Variable | Default | Purpose |
| --- | --- | --- |
| `RECANT_BACKEND` | `sqlite` when `node:sqlite` is available, else `local` | `local`, `sqlite` or `dkg` |
| `RECANT_STORE` | `.recant/notices.jsonl` | Local JSONL register file (`RECANT_BACKEND=local`) |
| `RECANT_DB` | `.recant/notices.sqlite` | SQLite register file (default backend when available) |
| `DKG_URL` | `http://127.0.0.1:9200` | DKG V10 node |
| `DKG_TOKEN` | — | Agent-scoped bearer token (never the node-admin token) |
| `DKG_CONTEXT_GRAPH` | — | Context Graph that holds the register (required for `dkg`) |
| `DKG_AGENT_ADDRESS` | — | Optional agent address |
| `RECANT_TRUST` | `trust.json` next to an explicit `RECANT_STORE`/`RECANT_DB`, else `.recant/trust.json` | Local trust registry |
| `RECANT_SYNC` | `sync` next to an explicit store/db, else `.recant/sync` (local backend) | Sync cursor/runs/quarantine base path (local backend) |
| `RECANT_IDENTITY` | `identity.json` next to an explicit store/db, else `.recant/identity.json` | Local issuer id for manual notices |
| `RECANT_ISSUER_ID` | — | Override the identity file (CI, shared team identity) |
| `PUBMED_API_KEY` | — | Optional PubMed E-utilities key (higher rate limit) |
| `OPENALEX_API_KEY` | — | OpenAlex key for live alias enrichment |

Defaults follow the register file you configure: when `RECANT_STORE` or `RECANT_DB` is set explicitly and `RECANT_TRUST`/`RECANT_IDENTITY` are not, the trust registry and identity files default to the same directory as that store/db file (sync state under the `local` backend likewise defaults to `sync` next to it; under the default sqlite backend sync state lives as tables inside `RECANT_DB`). With no explicit store/db, everything stays in `.recant/` under the current working directory, as before. Explicit `RECANT_TRUST`/`RECANT_IDENTITY`/`RECANT_SYNC` always win.

Each notice becomes one Knowledge Asset named `recant-notice-<hash>`. It is written to Working Memory, sealed, then shared to Shared Working Memory. Lookups are SPARQL queries over Shared Working Memory. The RDF mapping uses schema.org and PROV-O plus a small provisional vocabulary. See [docs/design.md](docs/design.md).

## Library

```ts
import { checkSources, registerFromEnv, trustFromEnv } from '@opendkg/recant';

const register = registerFromEnv();
const trust = await trustFromEnv();
const result = await checkSources(register, { text: draftAnswer }, { trust });
for (const r of result.results) console.log(r.verdict, r.input.value, r.summary);
```

`computeVerdict` takes the same `trust` input. With no registry every issuer is unverified, which is the safe default.

`createRecantModule({ register, trust })` is the library-only DKG-Wiki adapter. It exposes a read-only descriptor and `checkSources`, and deliberately no record/serve surface.

## Project layout

```
src/
  types.ts            data model
  identifiers.ts      DOI / arXiv / PMID / URL parsing and canonical IRIs
  notice.ts           validation, issuer ids, notice ids and event keys
  trust.ts            local trust registry, tiers and scopes
  identity.ts         local issuer identity for manual notices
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
  mcp.ts              stdio MCP server (read-only)
  cli.ts              recant CLI
  importers/          CSV, Retraction Watch, PubMed, Europe PMC, Crossref, OpenAlex
test/
  eval/               gold-set harness and synthetic cases
docs/
  brief.md            OpenDKG project brief
  design.md           data model, RDF mapping, trust model
  roadmap.md          what's next
```

## Origins and credits

Recant was created by [hottogo](https://github.com/hottogo) (OpenDKG community), who wrote the original brief, design and v0.1.0 prototype. The v0.1.1 trust and correctness work was implemented by [a-51-50](https://github.com/a-51-50).

## Contributing

Contributions follow the OpenDKG organisation defaults in [OpenDKG/.github](https://github.com/OpenDKG/.github): the Contributor Agreement, DCO sign-off (`git commit -s`), and pull requests reviewed by a maintainer. Please open an issue before starting large changes.

## License

[Apache-2.0](LICENSE). See [NOTICE](NOTICE).
