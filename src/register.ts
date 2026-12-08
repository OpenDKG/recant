import { appendFile, mkdir, readFile, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { DkgClient, DkgError, type ShareOutcome } from './dkg.js';
import { bindingsToNotices, lookupSparql, noticeToQuads } from './rdf.js';
import type { Notice } from './types.js';
import { ISSUER_WEIGHT } from './verdict.js';

/** Higher is stronger: a stronger observation wins an id collision. */
function observationRank(n: Notice): number {
	return ISSUER_WEIGHT[n.issuer.kind] ?? 0;
}

function stronger(a: Notice, b: Notice): boolean {
	return observationRank(a) > observationRank(b);
}

export interface RecordResult {
	id: string;
	status: 'recorded' | 'replaced' | 'duplicate' | 'pending';
	detail?: string;
}

/** Where notices live. Both backends are append-only: there is no update or delete. */
export interface Register {
	record(notice: Notice): Promise<RecordResult>;
	lookup(subjects: readonly string[]): Promise<Notice[]>;
}

/**
 * The local store format changed in v0.1.1 because notice ids now include the
 * issuer id. Older stores are not migrated: there is no safe way to invent the
 * issuer of a v0.1.0 row. The file starts with a header line so the version is
 * explicit, and a pre-v0.1.1 file is rejected with a clear instruction instead
 * of silently appearing empty.
 */
export const STORE_FORMAT_VERSION = 1;
const STORE_HEADER = JSON.stringify({ recantStoreVersion: STORE_FORMAT_VERSION });

/**
 * Local register in a JSON Lines file. Good for trying Recant offline, for
 * tests, and as a cache in front of the DKG. One notice per line; lines are
 * only ever appended.
 */
export class LocalRegister implements Register {
	private cache?: Map<string, Notice>;
	private snapshot?: { mtimeMs: number; size: number };
	private headerNeeded = false;

	constructor(private readonly path: string) {}

	/**
	 * Change detection is a stat on (mtimeMs, size), deliberately not fs.watch:
	 * watch semantics differ across platforms and the MCP server only needs to
	 * notice the change before the next lookup.
	 */
	private async fileSnapshot(): Promise<{ mtimeMs: number; size: number } | undefined> {
		try {
			const s = await stat(this.path);
			return { mtimeMs: s.mtimeMs, size: s.size };
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
			throw error;
		}
	}

	private async load(): Promise<Map<string, Notice>> {
		const snapshot = await this.fileSnapshot();
		const unchanged =
			snapshot === undefined
				? this.snapshot === undefined
				: this.snapshot !== undefined &&
					this.snapshot.mtimeMs === snapshot.mtimeMs &&
					this.snapshot.size === snapshot.size;
		if (this.cache && unchanged) return this.cache;
		const map = new Map<string, Notice>();
		let text = '';
		try {
			text = await readFile(this.path, 'utf8');
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
		}
		const lines = text.split('\n').filter((line) => line.trim());
		let first = 0;
		if (lines.length > 0) {
			let header: { recantStoreVersion?: unknown } | undefined;
			try {
				header = JSON.parse(lines[0]!) as { recantStoreVersion?: unknown };
			} catch {
				header = undefined;
			}
			if (typeof header?.recantStoreVersion !== 'number') {
				throw new Error(
					`recant store "${this.path}" is a v0.1.0 store (format 0), but notice ids changed in v0.1.1. ` +
						`Delete the store (or the .recant directory) and re-import your sources.`,
				);
			}
			if (header.recantStoreVersion !== STORE_FORMAT_VERSION) {
				throw new Error(
					`recant store "${this.path}" uses format ${header.recantStoreVersion}; this version reads format ` +
						`${STORE_FORMAT_VERSION}. Delete the store (or the .recant directory) and re-import your sources.`,
				);
			}
			first = 1;
		} else {
			this.headerNeeded = true;
		}
		for (const line of lines.slice(first)) {
			try {
				const n = JSON.parse(line) as Notice;
				if (!n || typeof n.id !== 'string') continue;
				const existing = map.get(n.id);
				// A damaged or weaker duplicate must not overwrite the stronger observation.
				if (!existing || stronger(n, existing)) map.set(n.id, n);
			} catch {
				// skip a damaged line rather than refuse the whole register
			}
		}
		this.cache = map;
		this.snapshot = snapshot;
		return map;
	}

	async record(notice: Notice): Promise<RecordResult> {
		const map = await this.load();
		const existing = map.get(notice.id);
		if (existing) {
			if (!stronger(notice, existing)) {
				return { id: notice.id, status: 'duplicate', detail: 'kept the stronger observation already on file' };
			}
			await mkdir(dirname(this.path), { recursive: true });
			await appendFile(this.path, `${JSON.stringify(notice)}\n`, 'utf8');
			this.snapshot = await this.fileSnapshot();
			map.set(notice.id, notice);
			return { id: notice.id, status: 'replaced', detail: 'kept the stronger incoming observation' };
		}
		await mkdir(dirname(this.path), { recursive: true });
		const prefix = this.headerNeeded ? `${STORE_HEADER}\n` : '';
		await appendFile(this.path, `${prefix}${JSON.stringify(notice)}\n`, 'utf8');
		this.headerNeeded = false;
		this.snapshot = await this.fileSnapshot();
		map.set(notice.id, notice);
		return { id: notice.id, status: 'recorded' };
	}

	async lookup(subjects: readonly string[]): Promise<Notice[]> {
		const wanted = new Set(subjects);
		return [...(await this.load()).values()].filter((n) => wanted.has(n.subject));
	}

	async size(): Promise<number> {
		return (await this.load()).size;
	}
}

export function kaName(notice: Notice): string {
	return `recant-notice-${notice.id.split(':').pop()}`;
}

/**
 * Register backed by an OriginTrail DKG V10 Context Graph. Each notice becomes
 * one Knowledge Asset: written to Working Memory, sealed, then shared to Shared
 * Working Memory so other nodes in the Context Graph can query it.
 *
 * Not yet done (see docs/roadmap.md): publishing to Verifiable Memory, which is
 * the on-chain, permanent layer. Shared Working Memory is replicated between
 * peers but TTL-bounded, so it is not yet the immutable record Recant is aiming for.
 */
export class DkgRegister implements Register {
	constructor(
		private readonly client: DkgClient,
		private readonly options: { lookupLimit?: number } = {},
	) {}

	async record(notice: Notice): Promise<RecordResult> {
		const name = kaName(notice);
		try {
			await this.client.createAsset(name);
		} catch (error) {
			if (error instanceof DkgError && error.status === 409) {
				return { id: notice.id, status: 'duplicate', detail: `Knowledge Asset ${name} already exists` };
			}
			throw error;
		}
		await this.client.write(name, noticeToQuads(notice));
		await this.client.finalize(name);
		const outcome: ShareOutcome = await this.client.share(name);
		if (outcome.status === 'shared') return { id: notice.id, status: 'recorded' };
		return {
			id: notice.id,
			status: 'pending',
			detail: outcome.jobId ? `share job ${outcome.jobId}` : 'share accepted, waiting on recovery job',
		};
	}

	async lookup(subjects: readonly string[]): Promise<Notice[]> {
		if (subjects.length === 0) return [];
		const out = new Map<string, Notice>();
		// Keep each query small; VALUES lists with thousands of IRIs are slow on most stores.
		for (let i = 0; i < subjects.length; i += 50) {
			const batch = subjects.slice(i, i + 50);
			const result = await this.client.query(lookupSparql(batch, this.options.lookupLimit ?? 1000));
			for (const n of bindingsToNotices(result).notices) out.set(n.id, n);
		}
		return [...out.values()];
	}
}
