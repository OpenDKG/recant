# Security

Please report vulnerabilities privately through GitHub's "Report a vulnerability" (Security tab) on this repository rather than in a public issue.

Areas that deserve particular scrutiny:

- SPARQL construction in `src/rdf.ts` (subjects are embedded as IRIs and must never allow injection).
- Validation of rows read back from other DKG nodes (`bindingsToNotices`).
- The MCP server, which must stay read-only for agents.
- Never commit DKG tokens. Use an agent-scoped token, not the node-admin token.
