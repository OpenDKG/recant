import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DkgClient } from './dkg.js';
import { DkgRegister, LocalRegister, type Register } from './register.js';
import { loadSqliteModule, SqliteRegister } from './sqlite.js';
import { TrustStore, type TrustRegistry } from './trust.js';

/**
 * Configuration comes from environment variables so that the CLI and the MCP
 * server behave the same way:
 *
 *   RECANT_BACKEND        sqlite when node:sqlite is available, else local; dkg is explicit
 *   RECANT_STORE          path of the local JSON Lines file (default .recant/notices.jsonl)
 *   RECANT_DB             path of the SQLite file (default .recant/notices.sqlite)
 *   DKG_URL               DKG V10 node, e.g. http://127.0.0.1:9200
 *   DKG_TOKEN             agent-scoped bearer token (never the node-admin token)
 *   DKG_CONTEXT_GRAPH     Context Graph id that holds the register
 *   DKG_AGENT_ADDRESS     optional agent address
 *   RECANT_TRUST          path of the local trust registry (default: trust.json next to an
 *                         explicitly configured RECANT_STORE/RECANT_DB, else .recant/trust.json)
 *   RECANT_SYNC           sync state base path for the local backend (default: sync/ next to
 *                         an explicitly configured RECANT_STORE/RECANT_DB, else .recant/sync)
 */

/** SQLite is the default where node:sqlite exists; Node 22 builds without it fall back to JSONL. */
export function sqliteBackendAvailable(): boolean {
	try {
		loadSqliteModule();
		return true;
	} catch {
		return false;
	}
}

export function defaultBackend(): 'local' | 'sqlite' {
	return sqliteBackendAvailable() ? 'sqlite' : 'local';
}

/**
 * A JSONL store must not be silently shadowed by a new, empty SQLite database.
 * This only applies when the backend was not chosen explicitly; an explicit
 * RECANT_BACKEND=sqlite is a deliberate choice and skips the guard.
 */
export function jsonlStoreShadowError(env: NodeJS.ProcessEnv = process.env): string | undefined {
	if (env.RECANT_BACKEND?.trim()) return undefined;
	if (defaultBackend() !== 'sqlite') return undefined;
	const jsonl = env.RECANT_STORE ?? '.recant/notices.jsonl';
	const db = env.RECANT_DB ?? '.recant/notices.sqlite';
	if (!existsSync(jsonl) || existsSync(db)) return undefined;
	return (
		`A JSONL store exists at "${jsonl}" but no SQLite store exists at "${db}". ` +
		`Set RECANT_BACKEND=local to keep using JSONL, or copy it into SQLite with: ` +
		`RECANT_BACKEND=sqlite recant import local "${jsonl}"`
	);
}

export function registerFromEnv(env: NodeJS.ProcessEnv = process.env): Register {
	const explicit = env.RECANT_BACKEND?.trim().toLowerCase();
	const backend = explicit || defaultBackend();
	if (backend === 'local') return new LocalRegister(env.RECANT_STORE ?? '.recant/notices.jsonl');
	if (backend === 'sqlite') {
		const shadow = jsonlStoreShadowError(env);
		if (shadow) throw new Error(shadow);
		return SqliteRegister.openSync(env.RECANT_DB ?? '.recant/notices.sqlite');
	}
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

/**
 * Directory holding local state files (trust registry, identity, local sync
 * state) when RECANT_TRUST/RECANT_IDENTITY/RECANT_SYNC are not set explicitly.
 * It follows the register file the user actually configured: the directory of
 * an explicit RECANT_DB (sqlite) or RECANT_STORE (local). With neither set,
 * the historical .recant/ directory is kept, so default setups are unchanged.
 */
export function stateDirFromEnv(env: NodeJS.ProcessEnv = process.env): string {
	const backend = env.RECANT_BACKEND?.trim().toLowerCase() || defaultBackend();
	const fromDb = env.RECANT_DB?.trim() ? dirname(env.RECANT_DB.trim()) : undefined;
	const fromStore = env.RECANT_STORE?.trim() ? dirname(env.RECANT_STORE.trim()) : undefined;
	if (backend === 'local') return fromStore ?? fromDb ?? '.recant';
	return fromDb ?? fromStore ?? '.recant';
}

export function identityPathFromEnv(env: NodeJS.ProcessEnv = process.env): string {
	return env.RECANT_IDENTITY ?? join(stateDirFromEnv(env), 'identity.json');
}

export function trustPathFromEnv(env: NodeJS.ProcessEnv = process.env): string {
	return env.RECANT_TRUST ?? join(stateDirFromEnv(env), 'trust.json');
}

/**
 * Load the local trust registry. A missing file is an empty registry: every
 * issuer is unverified until the user explicitly trusts it.
 */
export async function trustFromEnv(env: NodeJS.ProcessEnv = process.env): Promise<TrustRegistry> {
	return new TrustStore(trustPathFromEnv(env)).load();
}
