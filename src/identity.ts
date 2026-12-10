import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { identityPathFromEnv } from './config.js';
import { isValidIssuerId } from './notice.js';

/**
 * A local identity is the stable issuer id that manual notices are recorded
 * under. It lives in identity.json next to the configured store/db file
 * (default `.recant/identity.json`) so that two `recant add` runs on the
 * same machine produce observations from the same issuer, while a different
 * machine or user remains a separate observation.
 *
 * Set RECANT_ISSUER_ID to override the file (useful for CI and for a shared
 * team identity). The file is created on first use.
 */
export async function resolveIssuerId(
	options: { env?: NodeJS.ProcessEnv; path?: string } = {},
): Promise<string> {
	const env = options.env ?? process.env;
	const override = env.RECANT_ISSUER_ID?.trim();
	if (override) {
		if (!isValidIssuerId(override)) {
			throw new Error(`RECANT_ISSUER_ID is not a valid issuer id: "${override}"`);
		}
		return override;
	}
	const path = options.path ?? identityPathFromEnv(env);
	try {
		const parsed = JSON.parse(await readFile(path, 'utf8')) as { issuerId?: unknown };
		if (typeof parsed.issuerId === 'string' && isValidIssuerId(parsed.issuerId)) return parsed.issuerId;
		throw new Error(`identity file "${path}" has no valid issuerId`);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
	}
	const issuerId = `local:${randomUUID()}`;
	await mkdir(dirname(path), { recursive: true });
	await writeFile(path, `${JSON.stringify({ issuerId }, null, 2)}\n`, 'utf8');
	return issuerId;
}
