import { appendFile, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { loadSqliteModule } from './sqlite.js';

/**
 * Incremental sync state: one cursor per source, an append-only run log, and
 * the records the importer quarantined. The JSONL backend keeps three files
 * next to the register; SQLite keeps three tables in the same database.
 *
 * The quarantine log stores only the source record number and the reason, not
 * the source row: Retraction Watch rows contain personal data and must not be
 * copied into diagnostics.
 */
export const SYNC_FORMAT_VERSION = 1;

export interface SyncCursor {
	source: string;
	cursor?: string;
	updatedAt: string;
	lastRunId: string;
}

export interface IngestRun {
	id: string;
	source: string;
	startedAt: string;
	finishedAt: string;
	cursorBefore?: string;
	cursorAfter?: string;
	notices: number;
	aliases: number;
	quarantined: number;
	limit?: number;
	dryRun?: boolean;
	error?: string;
	detail?: string;
}

export interface QuarantineEntry {
	source: string;
	record: string;
	reason: string;
	createdAt: string;
}

export interface SyncState {
	cursors: SyncCursor[];
	runs: IngestRun[];
	quarantine: QuarantineEntry[];
}

export interface SyncStore {
	load(): Promise<SyncState>;
	getCursor(source: string): Promise<SyncCursor | undefined>;
	saveCursor(cursor: SyncCursor): Promise<void>;
	recordRun(run: IngestRun): Promise<void>;
	addQuarantine(entries: readonly Omit<QuarantineEntry, 'createdAt'>[]): Promise<number>;
}

const LOG_HEADER = JSON.stringify({ recantSyncLogVersion: SYNC_FORMAT_VERSION });

function checkHeader(line: string, path: string): boolean {
	let parsed: { recantSyncLogVersion?: unknown } | undefined;
	try {
		parsed = JSON.parse(line) as { recantSyncLogVersion?: unknown };
	} catch {
		parsed = undefined;
	}
	if (typeof parsed?.recantSyncLogVersion === 'number') {
		if (parsed.recantSyncLogVersion !== SYNC_FORMAT_VERSION) {
			throw new Error(`sync log "${path}" uses format ${parsed.recantSyncLogVersion}; delete it and re-sync`);
		}
		return true;
	}
	throw new Error(`sync log "${path}" has no format header; delete it and re-sync`);
}

async function readLog<T>(path: string): Promise<T[]> {
	let text = '';
	try {
		text = await readFile(path, 'utf8');
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
		throw error;
	}
	const lines = text.split('\n').filter((line) => line.trim());
	if (lines.length === 0) return [];
	if (!checkHeader(lines[0]!, path)) return [];
	const out: T[] = [];
	for (const line of lines.slice(1)) {
		try {
			out.push(JSON.parse(line) as T);
		} catch {
			// skip a damaged line; the next run still has the cursor
		}
	}
	return out;
}

async function appendLog<T>(path: string, values: readonly T[]): Promise<void> {
	if (values.length === 0) return;
	await mkdir(dirname(path), { recursive: true });
	let prefix = '';
	try {
		const s = await stat(path);
		if (s.size === 0) prefix = `${LOG_HEADER}\n`;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
		prefix = `${LOG_HEADER}\n`;
	}
	await appendFile(path, `${prefix}${values.map((value) => JSON.stringify(value)).join('\n')}\n`, 'utf8');
}

export class LocalSyncStore implements SyncStore {
	private readonly cursorFile: string;
	private readonly runsFile: string;
	private readonly quarantineFile: string;

	constructor(basePath = '.recant/sync') {
		this.cursorFile = `${basePath}.json`;
		this.runsFile = `${basePath}.runs.jsonl`;
		this.quarantineFile = `${basePath}.quarantine.jsonl`;
	}

	private async readCursors(): Promise<SyncCursor[]> {
		let text = '';
		try {
			text = await readFile(this.cursorFile, 'utf8');
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
			throw error;
		}
		let parsed: { recantSyncVersion?: unknown; cursors?: unknown } | undefined;
		try {
			parsed = JSON.parse(text) as { recantSyncVersion?: unknown; cursors?: unknown };
		} catch {
			parsed = undefined;
		}
		if (typeof parsed?.recantSyncVersion !== 'number') {
			throw new Error(`sync cursor file "${this.cursorFile}" has no format header; delete it and re-sync`);
		}
		if (parsed.recantSyncVersion !== SYNC_FORMAT_VERSION) {
			throw new Error(`sync cursor file "${this.cursorFile}" uses an unsupported format; delete it and re-sync`);
		}
		if (!Array.isArray(parsed.cursors)) return [];
		return parsed.cursors.filter(
			(cursor): cursor is SyncCursor =>
				typeof cursor === 'object' &&
				cursor !== null &&
				typeof (cursor as SyncCursor).source === 'string' &&
				typeof (cursor as SyncCursor).updatedAt === 'string' &&
				typeof (cursor as SyncCursor).lastRunId === 'string',
		);
	}

	async getCursor(source: string): Promise<SyncCursor | undefined> {
		return (await this.readCursors()).find((cursor) => cursor.source === source);
	}

	async saveCursor(cursor: SyncCursor): Promise<void> {
		const cursors = await this.readCursors();
		const next = cursors.filter((existing) => existing.source !== cursor.source);
		next.push(cursor);
		next.sort((a, b) => a.source.localeCompare(b.source));
		await mkdir(dirname(this.cursorFile), { recursive: true });
		const temp = `${this.cursorFile}.tmp`;
		await writeFile(
			temp,
			`${JSON.stringify({ recantSyncVersion: SYNC_FORMAT_VERSION, cursors: next }, null, 2)}\n`,
			'utf8',
		);
		await rename(temp, this.cursorFile);
	}

	async recordRun(run: IngestRun): Promise<void> {
		await appendLog(this.runsFile, [run]);
	}

	async addQuarantine(entries: readonly Omit<QuarantineEntry, 'createdAt'>[]): Promise<number> {
		const createdAt = new Date().toISOString();
		const rows = entries.map((entry) => ({ ...entry, createdAt }));
		await appendLog(this.quarantineFile, rows);
		return rows.length;
	}

	async load(): Promise<SyncState> {
		return {
			cursors: await this.readCursors(),
			runs: await readLog<IngestRun>(this.runsFile),
			quarantine: await readLog<QuarantineEntry>(this.quarantineFile),
		};
	}
}

export class SqliteSyncStore implements SyncStore {
	private constructor(
		private readonly db: DatabaseSync,
		private readonly path: string,
	) {}

	static openSync(path = '.recant/notices.sqlite'): SqliteSyncStore {
		mkdirSync(dirname(path), { recursive: true });
		const sqlite = loadSqliteModule();
		const db = new sqlite.DatabaseSync(path);
		try {
			db.exec('PRAGMA journal_mode = WAL;');
			db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);');
			const row = db.prepare('SELECT value FROM meta WHERE key = ?').get('sync_format') as
				| { value?: string }
				| undefined;
			if (row && row.value !== String(SYNC_FORMAT_VERSION)) {
				throw new Error(`sync state in "${path}" uses format ${row.value}; delete the database and re-sync`);
			}
			if (!row) {
				db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('sync_format', String(SYNC_FORMAT_VERSION));
			}
			db.exec(`
				CREATE TABLE IF NOT EXISTS sync_cursors (
					source TEXT PRIMARY KEY,
					cursor TEXT,
					updated_at TEXT NOT NULL,
					last_run_id TEXT NOT NULL
				);
				CREATE TABLE IF NOT EXISTS ingest_runs (
					id TEXT PRIMARY KEY,
					source TEXT NOT NULL,
					started_at TEXT NOT NULL,
					finished_at TEXT NOT NULL,
					cursor_before TEXT,
					cursor_after TEXT,
					notices INTEGER NOT NULL,
					aliases INTEGER NOT NULL,
					quarantined INTEGER NOT NULL,
					limit_n INTEGER,
					dry_run INTEGER,
					error TEXT,
					detail TEXT
				);
				CREATE INDEX IF NOT EXISTS ingest_runs_source ON ingest_runs(source);
				CREATE TABLE IF NOT EXISTS quarantine (
					id INTEGER PRIMARY KEY AUTOINCREMENT,
					source TEXT NOT NULL,
					record TEXT NOT NULL,
					reason TEXT NOT NULL,
					created_at TEXT NOT NULL
				);
				CREATE INDEX IF NOT EXISTS quarantine_source ON quarantine(source);
			`);
			return new SqliteSyncStore(db, path);
		} catch (error) {
			db.close();
			throw error;
		}
	}

	async getCursor(source: string): Promise<SyncCursor | undefined> {
		const row = this.db.prepare('SELECT source, cursor, updated_at, last_run_id FROM sync_cursors WHERE source = ?').get(source) as
			| { source: string; cursor: string | null; updated_at: string; last_run_id: string }
			| undefined;
		return row
			? {
					source: row.source,
					...(row.cursor ? { cursor: row.cursor } : {}),
					updatedAt: row.updated_at,
					lastRunId: row.last_run_id,
				}
			: undefined;
	}

	async saveCursor(cursor: SyncCursor): Promise<void> {
		this.db
			.prepare(
				`INSERT INTO sync_cursors (source, cursor, updated_at, last_run_id)
				 VALUES (?, ?, ?, ?)
				 ON CONFLICT(source) DO UPDATE SET
				 cursor = excluded.cursor,
				 updated_at = excluded.updated_at,
				 last_run_id = excluded.last_run_id`,
			)
			.run(cursor.source, cursor.cursor ?? null, cursor.updatedAt, cursor.lastRunId);
	}

	async recordRun(run: IngestRun): Promise<void> {
		this.db
			.prepare(
				`INSERT INTO ingest_runs
				 (id, source, started_at, finished_at, cursor_before, cursor_after, notices, aliases, quarantined, limit_n, dry_run, error, detail)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.run(
				run.id,
				run.source,
				run.startedAt,
				run.finishedAt,
				run.cursorBefore ?? null,
				run.cursorAfter ?? null,
				run.notices,
				run.aliases,
				run.quarantined,
				run.limit ?? null,
				run.dryRun ? 1 : 0,
				run.error ?? null,
				run.detail ?? null,
			);
	}

	async addQuarantine(entries: readonly Omit<QuarantineEntry, 'createdAt'>[]): Promise<number> {
		if (entries.length === 0) return 0;
		const createdAt = new Date().toISOString();
		const insert = this.db.prepare('INSERT INTO quarantine (source, record, reason, created_at) VALUES (?, ?, ?, ?)');
		this.db.exec('BEGIN');
		try {
			for (const entry of entries) insert.run(entry.source, entry.record, entry.reason, createdAt);
			this.db.exec('COMMIT');
		} catch (error) {
			this.db.exec('ROLLBACK');
			throw error;
		}
		return entries.length;
	}

	async load(): Promise<SyncState> {
		const cursors = this.db
			.prepare('SELECT source, cursor, updated_at, last_run_id FROM sync_cursors ORDER BY source')
			.all() as Array<{ source: string; cursor: string | null; updated_at: string; last_run_id: string }>;
		const runs = this.db
			.prepare(
				`SELECT id, source, started_at, finished_at, cursor_before, cursor_after, notices, aliases, quarantined, limit_n, dry_run, error, detail
				 FROM ingest_runs ORDER BY started_at`,
			)
			.all() as Array<{
			id: string;
			source: string;
			started_at: string;
			finished_at: string;
			cursor_before: string | null;
			cursor_after: string | null;
			notices: number;
			aliases: number;
			quarantined: number;
			limit_n: number | null;
			dry_run: number | null;
			error: string | null;
			detail: string | null;
		}>;
		const quarantine = this.db
			.prepare('SELECT source, record, reason, created_at FROM quarantine ORDER BY id')
			.all() as Array<{ source: string; record: string; reason: string; created_at: string }>;
		return {
			cursors: cursors.map((row) => ({
				source: row.source,
				...(row.cursor ? { cursor: row.cursor } : {}),
				updatedAt: row.updated_at,
				lastRunId: row.last_run_id,
			})),
			runs: runs.map((row) => ({
				id: row.id,
				source: row.source,
				startedAt: row.started_at,
				finishedAt: row.finished_at,
				...(row.cursor_before ? { cursorBefore: row.cursor_before } : {}),
				...(row.cursor_after ? { cursorAfter: row.cursor_after } : {}),
				notices: Number(row.notices),
				aliases: Number(row.aliases),
				quarantined: Number(row.quarantined),
				...(row.limit_n !== null ? { limit: Number(row.limit_n) } : {}),
				...(row.dry_run ? { dryRun: true } : {}),
				...(row.error ? { error: row.error } : {}),
				...(row.detail ? { detail: row.detail } : {}),
			})),
			quarantine: quarantine.map((row) => ({
				source: row.source,
				record: row.record,
				reason: row.reason,
				createdAt: row.created_at,
			})),
		};
	}

	close(): void {
		this.db.close();
	}
}

export function syncStoreFromEnv(env: NodeJS.ProcessEnv = process.env): SyncStore {
	const backend = (env.RECANT_BACKEND ?? 'local').toLowerCase();
	if (backend === 'sqlite') return SqliteSyncStore.openSync(env.RECANT_DB ?? '.recant/notices.sqlite');
	if (backend === 'local') return new LocalSyncStore(env.RECANT_SYNC ?? '.recant/sync');
	throw new Error('incremental sync needs RECANT_BACKEND=local or sqlite; DKG sync state is not implemented yet');
}
