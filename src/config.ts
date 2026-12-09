import { DkgClient } from './dkg.js';
import { DkgRegister, LocalRegister, type Register } from './register.js';
import { SqliteRegister } from './sqlite.js';
import { TrustStore, type TrustRegistry } from './trust.js';

/**
 * Configuration comes from environment variables so that the CLI and the MCP
 * server behave the same way:
 *
 *   RECANT_BACKEND        local (default) | sqlite | dkg
 *   RECANT_STORE          path of the local JSON Lines file (default .recant/notices.jsonl)
 *   RECANT_DB             path of the SQLite file (default .recant/notices.sqlite)
 *   DKG_URL               DKG V10 node, e.g. http://127.0.0.1:9200
 *   DKG_TOKEN             agent-scoped bearer token (never the node-admin token)
 *   DKG_CONTEXT_GRAPH     Context Graph id that holds the register
 *   DKG_AGENT_ADDRESS     optional agent address
 *   RECANT_TRUST          path of the local trust registry (default .recant/trust.json)
 */
export function registerFromEnv(env: NodeJS.ProcessEnv = process.env): Register {
	const backend = (env.RECANT_BACKEND ?? 'local').toLowerCase();
	if (backend === 'local') return new LocalRegister(env.RECANT_STORE ?? '.recant/notices.jsonl');
	if (backend === 'sqlite') return SqliteRegister.openSync(env.RECANT_DB ?? '.recant/notices.sqlite');
	if (backend !== 'dkg') throw new Error(`RECANT_BACKEND must be "local", "sqlite" or "dkg" (got "${backend}")`);
	const baseUrl = env.DKG_URL ?? 'http://127.0.0.1:9200';
	const contextGraphId = env.DKG_CONTEXT_GRAPH;
	if (!contextGraphId) throw new Error('DKG_CONTEXT_GRAPH is required when RECANT_BACKEND=dkg');
	return new DkgRegister(
		new DkgClient({
			baseUrl,
			contextGraphId,
			...(env.DKG_TOKEN ? { token: env.DKG_TOKEN } : {}),
			...(env.DKG_AGENT_ADDRESS ? { agentAddress: env.DKG_AGENT_ADDRESS } : {}),
		}),
	);
}

export function trustPathFromEnv(env: NodeJS.ProcessEnv = process.env): string {
	return env.RECANT_TRUST ?? '.recant/trust.json';
}

/**
 * Load the local trust registry. A missing file is an empty registry: every
 * issuer is unverified until the user explicitly trusts it.
 */
export async function trustFromEnv(env: NodeJS.ProcessEnv = process.env): Promise<TrustRegistry> {
	return new TrustStore(trustPathFromEnv(env)).load();
}
