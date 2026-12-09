import { mkdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Alias, Notice } from './types.js';
import { normaliseAlias, type RecordBatchResult, type RecordResult, type Register, type RegisterInfo } from './register.js';
import { ISSUER_WEIGHT } from './verdict.js';

/**
 * SQLite backend behind RECANT_BACKEND=sqlite. `node:sqlite` is loaded lazily so
 * the default JSONL backend still runs on Node 22 builds without the module;
 * selecting this backend there fails with a clear message instead of breaking
 * the package import.
 *
 * The full notice is stored as JSON in `body` while the indexed columns carry
 * the lookup keys. The schema version lives in `meta`; a different version is
 * rejected with the same delete-and-re-import rule as the JSONL store.
 */

export const SQLITE_FORMAT_VERSION = 1;
const require = createRequire(import.meta.url);

function loadSqlite(): typeof import('node:sqlite') {
	try {
		return require('node:sqlite') as typeof import('node:sqlite');
	} catch {
		throw new Error(
			'RECANT_BACKEND=sqlite requires a Node version with node:sqlite (Node 24+). ' +
				'Use RECANT_BACKEND=local or upgrade Node.',
		);
	}
}

export const loadSqliteModule = loadSqlite;

function stronger(a: Notice, b: Notice): boolean {
	return (ISSUER_WEIGHT[a.issuer.kind] ?? 0) > (ISSUER_WEIGHT[b.issuer.kind] ?? 0);
}

function placeholders(count: number): string {
	return Array.from({ length: count }, () => '?').join(',');
}

export class SqliteRegister implements Register {
	private constructor(
		private readonly db: DatabaseSync,
		private readonly path: string,
	) {}

	static openSync(path: string): SqliteRegister {
		mkdirSync(dirname(path), { recursive: true });
		const sqlite = loadSqlite();
		const db = new sqlite.DatabaseSync(path);
		try {
			db.exec('PRAGMA journal_mode = WAL;');
			db.exec('PRAGMA synchronous = NORMAL;');
			db.exec('PRAGMA cache_size = -65536;');
			db.exec('PRAGMA mmap_size = 268435456;');
			db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);');
			const row = db.prepare('SELECT value FROM meta WHERE key = ?').get('format') as
				| { value?: string }
				| undefined;
			if (row && row.value !== String(SQLITE_FORMAT_VERSION)) {
				throw new Error(
					`SQLite store "${path}" uses format ${row.value}; this version reads format ` +
						`${SQLITE_FORMAT_VERSION}. Delete the database and re-import your sources.`,
				);
			}
			if (!row) {
				db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('format', String(SQLITE_FORMAT_VERSION));
			}
			db.exec(`
				CREATE TABLE IF NOT EXISTS notices (
					id TEXT PRIMARY KEY,
					subject TEXT NOT NULL,
					kind TEXT NOT NULL,
					date TEXT NOT NULL,
					evidence_url TEXT NOT NULL,
					issuer_kind TEXT NOT NULL,
					issuer_id TEXT NOT NULL,
					recorded_at TEXT NOT NULL,
					body TEXT NOT NULL
				);
				CREATE INDEX IF NOT EXISTS notices_subject ON notices(subject);
				CREATE TABLE IF NOT EXISTS aliases (
					alias_key TEXT PRIMARY KEY,
					from_iri TEXT NOT NULL,
					to_iri TEXT NOT NULL,
					kind TEXT NOT NULL,
					source TEXT,
					body TEXT NOT NULL
				);
				CREATE INDEX IF NOT EXISTS aliases_from ON aliases(from_iri);
				CREATE INDEX IF NOT EXISTS aliases_to ON aliases(to_iri);
			`);
			return new SqliteRegister(db, path);
		} catch (error) {
			db.close();
			throw error;
		}
	}

	async record(notice: Notice): Promise<RecordResult> {
		const existing = this.db.prepare('SELECT body FROM notices WHERE id = ?').get(notice.id) as
			| { body: string }
			| undefined;
		if (existing) {
			let previous: Notice;
			try {
				previous = JSON.parse(existing.body) as Notice;
			} catch {
				previous = notice;
			}
			if (!stronger(notice, previous)) {
				return { id: notice.id, status: 'duplicate', detail: 'kept the stronger observation already on file' };
			}
			this.db
				.prepare(
					'UPDATE notices SET kind = ?, issuer_kind = ?, recorded_at = ?, body = ? WHERE id = ?',
				)
				.run(notice.kind, notice.issuer.kind, notice.recordedAt, JSON.stringify(notice), notice.id);
			return { id: notice.id, status: 'replaced', detail: 'kept the stronger incoming observation' };
		}
		this.db
			.prepare(
				`INSERT INTO notices
				 (id, subject, kind, date, evidence_url, issuer_kind, issuer_id, recorded_at, body)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.run(
				notice.id,
				notice.subject,
				notice.kind,
				notice.date,
				notice.evidenceUrl,
				notice.issuer.kind,
				notice.issuer.id,
				notice.recordedAt,
				JSON.stringify(notice),
			);
		return { id: notice.id, status: 'recorded' };
	}

	async recordMany(notices: readonly Notice[]): Promise<RecordBatchResult> {
		const counts: RecordBatchResult = { recorded: 0, replaced: 0, duplicates: 0 };
		if (notices.length === 0) return counts;
		const update = this.db.prepare(
			'UPDATE notices SET kind = ?, issuer_kind = ?, recorded_at = ?, body = ? WHERE id = ?',
		);
		// 100 rows x 9 columns stays under SQLite's default 999 bind variables.
		const CHUNK = 100;
		this.db.exec('BEGIN');
		try {
			for (let i = 0; i < notices.length; i += CHUNK) {
				const chunk = notices.slice(i, i + CHUNK);
				const ids = chunk.map((notice) => notice.id);
				if (new Set(ids).size !== ids.length) {
					// Preserve sequential collision semantics when one chunk names the same id twice.
					for (const notice of chunk) {
						const result = await this.record(notice);
						if (result.status === 'duplicate') counts.duplicates++;
						else if (result.status === 'replaced') counts.replaced++;
						else counts.recorded++;
					}
					continue;
				}
				const existingRows = this.db
					.prepare(`SELECT id, body FROM notices WHERE id IN (${placeholders(ids.length)})`)
					.all(...ids) as Array<{ id: string; body: string }>;
				const existing = new Map(existingRows.map((row) => [row.id, row.body]));
				const fresh = chunk.filter((notice) => !existing.has(notice.id));
				if (fresh.length > 0) {
					const rows = fresh.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ');
					const insert = this.db.prepare(
						`INSERT OR IGNORE INTO notices
						 (id, subject, kind, date, evidence_url, issuer_kind, issuer_id, recorded_at, body)
						 VALUES ${rows}`,
					);
					const params = fresh.flatMap((notice) => [
						notice.id,
						notice.subject,
						notice.kind,
						notice.date,
						notice.evidenceUrl,
						notice.issuer.kind,
						notice.issuer.id,
						notice.recordedAt,
						JSON.stringify(notice),
					]);
					const result = insert.run(...params);
					if (Number(result.changes) !== fresh.length) {
						throw new Error('SQLite batch insert was partially ignored; retry the batch');
					}
					counts.recorded += fresh.length;
				}
				for (const notice of chunk) {
					const body = existing.get(notice.id);
					if (body === undefined) continue;
					let previous: Notice;
					try {
						previous = JSON.parse(body) as Notice;
					} catch {
						previous = notice;
					}
					if (!stronger(notice, previous)) {
						counts.duplicates++;
						continue;
					}
					update.run(notice.kind, notice.issuer.kind, notice.recordedAt, JSON.stringify(notice), notice.id);
					counts.replaced++;
				}
			}
			this.db.exec('COMMIT');
		} catch (error) {
			this.db.exec('ROLLBACK');
			throw error;
		}
		return counts;
	}

	async lookup(subjects: readonly string[]): Promise<Notice[]> {
		if (subjects.length === 0) return [];
		const out: Notice[] = [];
		const seen = new Set<string>();
		for (let i = 0; i < subjects.length; i += 500) {
			const batch = subjects.slice(i, i + 500);
			const rows = this.db
				.prepare(`SELECT body FROM notices WHERE subject IN (${placeholders(batch.length)})`)
				.all(...batch) as Array<{ body: string }>;
			for (const row of rows) {
				try {
					const notice = JSON.parse(row.body) as Notice;
					if (typeof notice.id === 'string' && !seen.has(notice.id)) {
						seen.add(notice.id);
						out.push(notice);
					}
				} catch {
					// skip a damaged row rather than refuse the whole store
				}
			}
		}
		return out;
	}

	async aliases(subjects: readonly string[]): Promise<Alias[]> {
		if (subjects.length === 0) return [];
		const out = new Map<string, Alias>();
		for (let i = 0; i < subjects.length; i += 400) {
			const batch = subjects.slice(i, i + 400);
			const marks = placeholders(batch.length);
			const rows = this.db
				.prepare(`SELECT body FROM aliases WHERE from_iri IN (${marks}) OR to_iri IN (${marks})`)
				.all(...batch, ...batch) as Array<{ body: string }>;
			for (const row of rows) {
				try {
					const alias = normaliseAlias(JSON.parse(row.body) as Alias);
					if (alias) out.set(`${alias.kind}\n${alias.from}\n${alias.to}`, alias);
				} catch {
					// skip a damaged alias row
				}
			}
		}
		return [...out.values()];
	}

	async recordAliases(aliases: readonly Alias[]): Promise<number> {
		const insert = this.db.prepare(
			`INSERT OR IGNORE INTO aliases (alias_key, from_iri, to_iri, kind, source, body)
			 VALUES (?, ?, ?, ?, ?, ?)`,
		);
		let changes = 0;
		for (const raw of aliases) {
			const alias = normaliseAlias(raw);
			if (!alias) continue;
			const key = `${alias.kind}\n${alias.from}\n${alias.to}`;
			const result = insert.run(
				key,
				alias.from,
				alias.to,
				alias.kind,
				alias.source ?? null,
				JSON.stringify(alias),
			);
			changes += Number(result.changes);
		}
		return changes;
	}

	async aliasCount(): Promise<number> {
		const row = this.db.prepare('SELECT COUNT(*) AS n FROM aliases').get() as { n: number | bigint };
		return Number(row.n);
	}

	async size(): Promise<number> {
		const row = this.db.prepare('SELECT COUNT(*) AS n FROM notices').get() as { n: number | bigint };
		return Number(row.n);
	}

	async info(): Promise<RegisterInfo> {
		try {
			return { backend: 'sqlite', lastModified: statSync(this.path).mtime.toISOString() };
		} catch {
			return { backend: 'sqlite' };
		}
	}

	close(): void {
		this.db.close();
	}
}
