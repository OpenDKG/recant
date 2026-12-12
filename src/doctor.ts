import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { defaultBackend, identityPathFromEnv, jsonlStoreShadowError, trustPathFromEnv } from './config.js';
import { isValidIssuerId } from './notice.js';
import { LocalRegister } from './register.js';
import { SqliteRegister } from './sqlite.js';
import { TrustStore } from './trust.js';

/**
 * `recant doctor` answers "why is this store not behaving?" without reading the
 * whole register. It validates the local formats and reports counts; it does
 * not contact a DKG node.
 */
export interface DoctorCheck {
	name: string;
	ok: boolean;
	detail: string;
}

export interface DoctorReport {
	ok: boolean;
	backend: string;
	checks: DoctorCheck[];
	counts?: {
		notices?: number;
		aliases?: number;
		trustEntries?: number;
	};
}

function identityPath(env: NodeJS.ProcessEnv): string {
	return identityPathFromEnv(env);
}

async function identityCheck(env: NodeJS.ProcessEnv): Promise<DoctorCheck> {
	const override = env.RECANT_ISSUER_ID?.trim();
	if (override) {
		return {
			name: 'identity',
			ok: isValidIssuerId(override),
			detail: isValidIssuerId(override)
				? `RECANT_ISSUER_ID is ${override}`
				: 'RECANT_ISSUER_ID is not a valid issuer id',
		};
	}
	const path = identityPath(env);
	try {
		const parsed = JSON.parse(await readFile(path, 'utf8')) as { issuerId?: unknown };
		const ok = typeof parsed.issuerId === 'string' && isValidIssuerId(parsed.issuerId);
		return {
			name: 'identity',
			ok,
			detail: ok ? `${path} has ${String(parsed.issuerId)}` : `${path} has no valid issuerId`,
		};
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
			return {
				name: 'identity',
				ok: true,
				detail: `${path} is not created yet (recant add will create it)`,
			};
		}
		return {
			name: 'identity',
			ok: false,
			detail: `${path} could not be read: ${(error as Error).message}`,
		};
	}
}

export async function runDoctor(env: NodeJS.ProcessEnv = process.env): Promise<DoctorReport> {
	const backend = env.RECANT_BACKEND?.trim().toLowerCase() || defaultBackend();
	const checks: DoctorCheck[] = [];
	const report: DoctorReport = { ok: true, backend, checks };

	if (backend !== 'local' && backend !== 'sqlite' && backend !== 'dkg') {
		checks.push({
			name: 'backend',
			ok: false,
			detail: `RECANT_BACKEND must be local, sqlite or dkg (got "${backend}")`,
		});
		report.ok = false;
		return report;
	}
	checks.push({ name: 'backend', ok: true, detail: backend });

	if (backend === 'dkg') {
		const graph = env.DKG_CONTEXT_GRAPH?.trim();
		checks.push({
			name: 'dkg config',
			ok: Boolean(graph),
			detail: graph ? `context graph ${graph}` : 'DKG_CONTEXT_GRAPH is not set',
		});
		checks.push({
			name: 'dkg reachability',
			ok: true,
			detail: 'not checked by doctor; run a real lookup to contact the node',
		});
		report.ok = checks.every((c) => c.ok);
		return report;
	}

	if (backend === 'local') {
		const register = new LocalRegister(env.RECANT_STORE ?? '.recant/notices.jsonl');
		try {
			const notices = await register.size();
			checks.push({ name: 'store', ok: true, detail: `${notices} notice(s), format accepted` });
			report.counts = { ...(report.counts ?? {}), notices };
		} catch (error) {
			checks.push({ name: 'store', ok: false, detail: (error as Error).message });
		}

		try {
			const aliases = await register.aliasCount();
			checks.push({ name: 'aliases', ok: true, detail: `${aliases} alias link(s), format accepted` });
			report.counts = { ...(report.counts ?? {}), aliases };
		} catch (error) {
			checks.push({ name: 'aliases', ok: false, detail: (error as Error).message });
		}
	} else {
		const shadow = jsonlStoreShadowError(env);
		if (shadow) {
			checks.push({ name: 'store', ok: false, detail: shadow });
		} else {
			const dbPath = env.RECANT_DB ?? '.recant/notices.sqlite';
			if (!existsSync(dbPath)) {
				checks.push({ name: 'store', ok: true, detail: `0 notice(s), ${dbPath} is not created yet` });
				checks.push({ name: 'aliases', ok: true, detail: '0 alias link(s)' });
				report.counts = { ...(report.counts ?? {}), notices: 0, aliases: 0 };
			} else {
				try {
					const register = SqliteRegister.openSync(dbPath);
					try {
						const notices = await register.size();
						const aliases = await register.aliasCount();
						checks.push({ name: 'store', ok: true, detail: `${notices} notice(s), SQLite format accepted` });
						checks.push({ name: 'aliases', ok: true, detail: `${aliases} alias link(s), format accepted` });
						report.counts = { ...(report.counts ?? {}), notices, aliases };
					} finally {
						register.close();
					}
				} catch (error) {
					checks.push({ name: 'store', ok: false, detail: (error as Error).message });
				}
			}
		}
	}

	const trustPath = trustPathFromEnv(env);
	try {
		const entries = await new TrustStore(trustPath).list();
		checks.push({
			name: 'trust',
			ok: true,
			detail: entries.length > 0 ? `${entries.length} trusted issuer(s)` : `${trustPath} is empty or missing`,
		});
		report.counts = { ...(report.counts ?? {}), trustEntries: entries.length };
	} catch (error) {
		checks.push({ name: 'trust', ok: false, detail: (error as Error).message });
	}

	checks.push(await identityCheck(env));
	report.ok = checks.every((c) => c.ok);
	return report;
}

export function formatDoctor(report: DoctorReport): string {
	const lines = [`backend ${report.backend}`];
	for (const check of report.checks) {
		lines.push(`${check.ok ? 'OK  ' : 'FAIL'} ${check.name}: ${check.detail}`);
	}
	if (report.counts) {
		const counts = Object.entries(report.counts).map(([k, v]) => `${k}=${v}`);
		if (counts.length > 0) lines.push(`counts ${counts.join(' ')}`);
	}
	return lines.join('\n');
}
