import { createRequire } from 'node:module';
import { checkSources as runCheckSources, type CheckRequest, type CheckResult } from './check.js';
import { trustFromEnv } from './config.js';
import { LocalRegister, type Register } from './register.js';
import type { TrustRegistry } from './trust.js';

const require = createRequire(import.meta.url);
const PACKAGE_VERSION = (require('../../package.json') as { version?: string }).version ?? '0.0.0';

/**
 * Library-only integration point for DKG-Wiki. Recant enters the Workspace as
 * a module that imports checkSources directly; there is no second daemon, no
 * Streamable HTTP server and no write tool. The descriptor is safe to render
 * in the Workspace's existing MCP hub.
 */
export const RECANT_WORKSPACE_MODULE = {
	name: 'recant',
	title: 'Recant retraction register',
	version: PACKAGE_VERSION,
	transport: 'in-process',
	readOnly: true,
	tools: ['check_sources'],
	writes: [],
} as const;

export interface RecantWorkspaceOptions {
	store?: string;
	register?: Register;
	trust?: TrustRegistry;
}

export interface RecantWorkspaceModule {
	descriptor: typeof RECANT_WORKSPACE_MODULE;
	checkSources(request: CheckRequest): Promise<CheckResult>;
}

export function createRecantModule(options: RecantWorkspaceOptions = {}): RecantWorkspaceModule {
	const register = options.register ?? new LocalRegister(options.store ?? '.recant/notices.jsonl');
	return {
		descriptor: RECANT_WORKSPACE_MODULE,
		async checkSources(request: CheckRequest): Promise<CheckResult> {
			// Without an injected register, options.store is a JSONL path:
			// derive the default trust location next to it (an explicit
			// RECANT_TRUST in the environment still wins). With an injected
			// register, options.store is unused and trust follows the env.
			const trust =
				options.trust ??
				(await trustFromEnv(
					options.store && !options.register
						? { ...process.env, RECANT_BACKEND: 'local', RECANT_STORE: options.store }
						: undefined,
				));
			return runCheckSources(register, request, { trust });
		},
	};
}
