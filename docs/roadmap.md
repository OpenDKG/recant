# Roadmap

Rough order. Each item should become a GitHub issue before work starts.

## v0.2: make it real on the DKG

- [ ] Run against a live DKG V10 node and fix whatever the mock missed (response shapes, query view, share recovery jobs).
- [ ] Publish sealed notices to **Verifiable Memory** so they are permanent and anchored on chain, and record the UAL on each notice. Until then the register is replicated but not immutable.
- [ ] Batch import: many notices per Knowledge Asset (within the 4 MiB Shared Working Memory gossip cap) so that a full Retraction Watch import is affordable.
- [ ] Local cache in front of the DKG backend for fast repeated checks.

## v0.3: trust

- [ ] Signed issuer attestations (DID / Verifiable Credentials), so a "publisher" notice can be checked against the publisher's key.
- [ ] A curator allowlist per Context Graph, plus a separate low-weight community graph.
- [ ] A dispute workflow: link a counter-notice to the notice it disputes.

## v0.4: coverage beyond scholarly retractions

- [ ] A fact-check importer for ClaimReview markup (schema.org), which many fact-checkers already publish.
- [ ] News corrections: parse correction notes from publishers that mark them up.
- [ ] A Crossref Crossmark updates importer (corrections and retractions registered by publishers).

## Integrations

- [ ] Source-Watch calls `check_sources` during scans.
- [ ] A DKG Swarm listing so agents can find the register.
- [ ] A browser extension badge on DOI links (later).

## Open questions

- Should arXiv notices apply per version? (They are version-less today.)
- Should `not-in-register` responses include whether the identifier resolved at all?
- Incentives: is a TRAC-rewarded curation paranet worth the moderation burden?
