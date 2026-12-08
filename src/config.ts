import { DkgClient } from './dkg.js';
import { DkgRegister, LocalRegister, type Register } from './register.js';

/**
 * Configuration comes from environment variables so that the CLI and the MCP
 * server behave the same way:
 *
 *   RECANT_BACKEND        local (default) | dkg
 *   RECANT_STORE          path of the local JSON Lines file (default .recant/notices.jsonl)
 *   DKG_URL               DKG V10 node, e.g. http://127.0.0.1:9200
 *   DKG_TOKEN             agent-scoped bearer token (never the node-admin token)
 *   DKG_CONTEXT_GRAPH     Context Graph id that holds the register
 *   DKG_AGENT_ADDRESS     optional agent address
 */
export function registerFromEnv(env: NodeJS.ProcessEnv = process.env): Register {
	const backend = (env.RECANT_BACKEND ?? 'local').toLowerCase();
	if (backend === 'local') return new LocalRegister(env.RECANT_STORE ?? '.recant/notices.jsonl');
	if (backend !== 'dkg') throw new Error(`RECANT_BACKEND must be "local" or "dkg" (got "${backend}")`);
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
