import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { LocalRegister } from './register.js';

/**
 * A snapshot manifest is a plain, offline description of a local register:
 * counts, the files that make it up, and their SHA-256. It is deliberately
 * unsigned; evidence-kit signing is the next step and is not replaced here.
 */
export const SNAPSHOT_FORMAT = 'recant-snapshot/1';

export interface SnapshotFile {
	path: string;
	sha256: string;
	bytes: number;
}

export interface SnapshotManifest {
	format: typeof SNAPSHOT_FORMAT;
	version: string;
	generatedAt: string;
	backend: string;
	counts: { notices: number; aliases: number };
	files: { notices?: SnapshotFile; aliases?: SnapshotFile };
}

export interface SnapshotOptions {
	outDir: string;
	store?: string;
	backend?: string;
	now?: Date;
}

const require = createRequire(import.meta.url);
const PACKAGE = require('../../package.json') as { version?: string };

async function fileInfo(path: string): Promise<SnapshotFile | undefined> {
	try {
		const data = await readFile(path);
		return {
			path,
			sha256: createHash('sha256').update(data).digest('hex'),
			bytes: data.length,
		};
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
		throw error;
	}
}

export async function createSnapshot(
	options: SnapshotOptions,
): Promise<{ manifestPath: string; manifest: SnapshotManifest }> {
	const backend = (options.backend ?? process.env.RECANT_BACKEND ?? 'local').toLowerCase();
	if (backend !== 'local') {
		throw new Error('snapshot currently supports the local JSONL backend only; export or re-import into JSONL');
	}
	const store = options.store ?? process.env.RECANT_STORE ?? '.recant/notices.jsonl';
	const aliasPath = `${store}.aliases.jsonl`;
	const register = new LocalRegister(store);
	const counts = {
		notices: await register.size(),
		aliases: await register.aliasCount(),
	};
	const manifest: SnapshotManifest = {
		format: SNAPSHOT_FORMAT,
		version: PACKAGE.version ?? '0.0.0',
		generatedAt: (options.now ?? new Date()).toISOString(),
		backend,
		counts,
		files: {
			...(await fileInfo(store).then((file) => (file ? { notices: file } : {}))),
			...(await fileInfo(aliasPath).then((file) => (file ? { aliases: file } : {}))),
		},
	};
	await mkdir(options.outDir, { recursive: true });
	const manifestPath = join(options.outDir, 'manifest.json');
	await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
	return { manifestPath, manifest };
}

export function formatSnapshot(manifest: SnapshotManifest, manifestPath?: string): string {
	const lines = [
		`snapshot ${manifest.format} version=${manifest.version}`,
		`generated ${manifest.generatedAt} backend=${manifest.backend}`,
		`notices ${manifest.counts.notices} aliases ${manifest.counts.aliases}`,
	];
	for (const [name, file] of Object.entries(manifest.files)) {
		if (file) lines.push(`${name} ${file.sha256} ${file.bytes} bytes ${file.path}`);
	}
	if (manifestPath) lines.push(`manifest ${manifestPath}`);
	return lines.join('\n');
}
