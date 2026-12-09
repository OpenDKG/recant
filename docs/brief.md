# OpenDKG Project Brief: Recant

**Working name:** Recant | **Author:** hottogo (OpenDKG community) | **Date:** 8 December 2026 | **Status:** Draft

## User problem

AI agents and the people using them cite sources that have since been retracted, corrected or debunked. The information that a source has a problem is public but scattered: publisher notices, Retraction Watch, fact-checkers, newsroom corrections. None of it is in one place an agent can query before it answers. The result is confident answers built on withdrawn science and debunked claims.

Who has it: anyone using AI for research, journalism, policy, health or education, and the builders of those agents.

Frustrations with current options: Retraction Watch is excellent but covers scholarly retractions only, and it is a dataset, not a live check. Fact-check data is fragmented across outlets. Nothing combines them, and no shared record exists that many parties can add to without one gatekeeper.

## Proposed tool

A small register of dated, evidenced notices ("this DOI was retracted on this date, here is the notice"). Agents check their sources through one MCP tool. The verdicts are simple: do-not-cite, caution, no-active-notice, not-in-register.

## Existing technology we can reuse

- Retraction Watch database (open via Crossref) to seed the register.
- OriginTrail DKG V10 node HTTP API for the shared, replicated store.
- Model Context Protocol, so any MCP-capable agent can use it without custom code.
- schema.org and PROV-O for the RDF mapping.
- Source-Watch (OpenDKG) as a natural consumer.

## MVP and exclusions

**First release (v0.1.1, this repository):**

1. Notice model with issuer identity, canonical identifiers, deterministic observation ids and event keys.
2. Streaming Retraction Watch importer, local register, trust registry, CLI check.
3. Read-only MCP server with template-only output, and a DKG backend that shares to Shared Working Memory.

**Not included yet:** Verifiable Memory publishing, signed issuer attestations, news-correction and fact-check importers, a web UI, write access for agents.

**Basic success test:** an agent connected over MCP refuses, or flags, a retracted paper that appears in its draft, and points to the corrected version when there is one.

## Optional integrations

**DKG: Yes, optional.** The local backend works without it. The DKG adds the multi-writer, tamper-evident shared record that is the point of the project.

**What leaves the user's device:** in `check`, only source identifiers (DOIs and URLs) are sent to the configured DKG node, never the full draft text. Notices are public by design.

**Blackbox: Later.** It could guard agents that are allowed to propose notices.

## Practical ownership and maintenance

**Repository:** OpenDKG/recant | **Maintainer/Lead contact:** (TBD) | **License/IP:** Apache-2.0 (org default); imported datasets keep their own terms | **Dependencies and costs:** Node.js only at runtime; DKG node and TRAC costs only for the DKG backend

## Risks and next step

**Privacy/security/operational risks:**

- Bad-faith notices against legitimate sources. Mitigated by requiring evidence, an explicit local trust registry that caps unregistered or out-of-scope issuers at caution, and no agent write access; signed attestations are planned.
- Dataset licensing for bulk imports.
- Shared Working Memory is not permanent until Verifiable Memory publishing lands.

**First demonstration:** import the full Retraction Watch CSV into a test Context Graph, then show an agent catching a retracted paper over MCP.

**Founders' agreed next action:** (TBD)
