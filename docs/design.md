# Recant design

## Notice

| Field | Required | Notes |
| --- | --- | --- |
| `id` | yes | `urn:recant:notice:<sha256(subject, kind, date, evidenceUrl)[0:32]>`. The same notice always gets the same id. |
| `subject` | yes | Canonical IRI of the source (see below). |
| `kind` | yes | `retraction`, `correction`, `expression-of-concern`, `withdrawal`, `reinstatement`, `fact-check` |
| `date` | yes | `YYYY-MM-DD` the notice took effect. |
| `evidenceUrl` | yes | Link to the official notice. A notice without evidence is rejected. |
| `issuer.kind` | yes | `publisher`, `journal`, `author`, `fact-checker`, `registry-import`, `community` |
| `issuer.name` | no | e.g. "Example Press". |
| `reason` | no | Plain text, at most 500 characters. |
| `rating` | fact-check only | `false`, `misleading`, `mixed`, `true` |
| `replacement` | no | Canonical IRI of the corrected or replacing version. |
| `importSource` | no | e.g. `retraction-watch`. |
| `recordedBy`, `recordedAt` | `recordedAt` yes | Who recorded it in Recant, and when. Not part of the id. |

## Canonical identifiers

| Input | Canonical IRI |
| --- | --- |
| `10.5555/ABC`, `doi:10.5555/abc`, `https://dx.doi.org/10.5555/ABC` | `https://doi.org/10.5555/abc` (DOIs are case-insensitive) |
| `arXiv:2101.01234v3`, `https://arxiv.org/pdf/2101.01234v2` | `https://arxiv.org/abs/2101.01234` (version dropped) |
| `PMID: 00123456`, PubMed URL | `https://pubmed.ncbi.nlm.nih.gov/123456/` |
| Any other http(s) URL | https, lower-case host without `www.`, no fragment, no tracking parameters, sorted query, no trailing slash |

Characters that could break out of an IRI in SPARQL (space, `<`, `>`, `"`, `{`, `}`, `|`, `\`, `^`, backtick) are percent-encoded. Any IRI that still contains one is refused, never escaped. That's what makes the lookup query safe from SPARQL injection.

Dropping arXiv versions is a judgement call: a withdrawal of one version usually matters to anyone citing any version. Per-version notices are an open question.

## Verdict rules

Notices for a subject are replayed oldest first (by `date`, then `recordedAt`):

- `retraction` and `withdrawal` set *retracted*. `reinstatement` clears *retracted* and *concern*.
- `expression-of-concern` sets *concern*. `correction` sets *corrected*.
- `fact-check` rated `false` or `misleading` sets *disputed*. A later `mixed` or `true` rating clears it.

Then:

1. *retracted* with issuer weight ≥ 0.8 → `do-not-cite`.
2. *retracted* from a lower-weight issuer → `caution`.
3. Any of *concern*, *disputed*, *corrected* → `caution`, with `citeInstead` set if a notice gave a `replacement`.
4. Notices exist but none is active → `no-active-notice`.
5. No notices → `not-in-register`.

Issuer weights: publisher, journal and author 1.0; registry-import 0.9; fact-checker 0.8; community 0.3.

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
| `schema:publisher` | issuer name literal |
| `schema:description` | reason literal |
| `recant:rating` | literal |
| `recant:replacement` | replacement IRI |
| `recant:importSource` | literal |
| `prov:wasAttributedTo` | recorder literal |
| `prov:generatedAtTime` | literal ISO timestamp |

`recant:` = `https://opendkg.org/ns/recant#` (provisional; not yet published as a vocabulary).

## Reading from untrusted nodes

Query rows come from other people's nodes. Each row is run back through `createNotice`, so the same validation applies, and its id is recomputed from its content. A row whose stored id does not match is dropped. A node can therefore not alter the kind, date, subject or evidence of an existing notice without the change showing up as a different notice.

## Trust model and open questions

- **Who can write?** In v0.1, anyone with write access to the Context Graph. Options: a curated Context Graph with an allowlist of writers; DID-signed issuer attestations so a "publisher" notice can be checked against the publisher's own key; a separate community graph with lower weight.
- **Disputes.** Two contradictory notices on the same date are both kept. The verdict engine is conservative: retraction beats correction on the same date.
- **Incentives.** A DKG paranet with TRAC rewards for curators who add well-evidenced notices could address the cold-start problem. It would need a review step so that volume isn't rewarded over accuracy.
