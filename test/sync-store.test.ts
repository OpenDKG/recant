import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
	LocalSyncStore,
	SqliteSyncStore,
	syncStoreFromEnv,
	type IngestRun,
} from '../src/sync.js';

const sqliteAvailable = await import('node:sqlite').then(
	() => true,
	() => false,
);

const run: IngestRun = {
	id: 'sync:1',
	source: 'pubmed',
	startedAt: '2024-01-01T00:00:00.000Z',
	finishedAt: '2024-01-01T00:00:01.000Z',
	cursorBefore: '2023-12-01',
	cursorAfter: '2024-01-01',
	notices: 2,
	aliases: 1,
	quarantined: 3,
};

test('the JSONL sync store round-trips cursors, runs and quarantine', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'recant-sync-'));
	try {
		const base = join(dir, 'sync');
		const store = new LocalSyncStore(base);
		assert.equal(await store.getCursor('pubmed'), undefined);
		await store.saveCursor({
			source: 'pubmed',
			cursor: '2024-01-01',
			updatedAt: '2024-01-01T00:00:01.000Z',
			lastRunId: 'sync:1',
		});
		await store.recordRun(run);
		assert.equal(
			await store.addQuarantine([
				{ source: 'pubmed', record: '4', reason: 'no RetractionNature' },
			]),
			1,
		);

		const reloaded = new LocalSyncStore(base);
		assert.deepEqual(await reloaded.getCursor('pubmed'), {
			source: 'pubmed',
			cursor: '2024-01-01',
			updatedAt: '2024-01-01T00:00:01.000Z',
			lastRunId: 'sync:1',
		});
		assert.deepEqual(await reloaded.listCursors(), [
			{
				source: 'pubmed',
				cursor: '2024-01-01',
				updatedAt: '2024-01-01T00:00:01.000Z',
				lastRunId: 'sync:1',
			},
		]);
		const state = await reloaded.load();
		assert.equal(state.cursors.length, 1);
		assert.equal(state.runs.length, 1);
		assert.equal(state.runs[0]!.notices, 2);
		assert.equal(state.quarantine.length, 1);
		assert.equal(state.quarantine[0]!.reason, 'no RetractionNature');
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('the SQLite sync store round-trips cursors, runs and quarantine', { skip: !sqliteAvailable }, async () => {
	const dir = await mkdtemp(join(tmpdir(), 'recant-sync-'));
	try {
		const db = join(dir, 'notices.sqlite');
		const store = SqliteSyncStore.openSync(db);
		await store.saveCursor({
			source: 'crossref',
			cursor: '2024-02-01',
			updatedAt: '2024-02-01T00:00:01.000Z',
			lastRunId: 'sync:2',
		});
		await store.recordRun({ ...run, id: 'sync:2', source: 'crossref' });
		assert.equal(
			await store.addQuarantine([{ source: 'crossref', record: '7', reason: 'unknown update type' }]),
			1,
		);
		store.close();

		const reopened = SqliteSyncStore.openSync(db);
		assert.equal((await reopened.getCursor('crossref'))?.cursor, '2024-02-01');
		assert.equal((await reopened.listCursors()).length, 1);
		const state = await reopened.load();
		assert.equal(state.cursors.length, 1);
		assert.equal(state.runs.length, 1);
		assert.equal(state.quarantine.length, 1);
		reopened.close();
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('syncStoreFromEnv follows the backend and rejects DKG', async () => {
	assert.ok(syncStoreFromEnv({ RECANT_BACKEND: 'local' }) instanceof LocalSyncStore);
	assert.throws(() => syncStoreFromEnv({ RECANT_BACKEND: 'dkg' }), /local or sqlite/);
});

test('syncStoreFromEnv without a backend follows the sqlite register default', { skip: !sqliteAvailable }, async () => {
	const dir = await mkdtemp(join(tmpdir(), 'recant-sync-env-'));
	try {
		const store = syncStoreFromEnv({ RECANT_DB: join(dir, 'notices.sqlite') });
		assert.ok(store instanceof SqliteSyncStore);
		store.close();
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('local sync state derives next to an explicit RECANT_STORE', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'recant-sync-env-'));
	try {
		const store = syncStoreFromEnv({
			RECANT_BACKEND: 'local',
			RECANT_STORE: join(dir, 'sub', 'notices.jsonl'),
		});
		assert.ok(store instanceof LocalSyncStore);
		await store.saveCursor({
			source: 'crossref',
			cursor: '2024-02-01',
			updatedAt: '2024-02-02T00:00:00.000Z',
			lastRunId: 'sync:1',
		});
		const written = JSON.parse(await readFile(join(dir, 'sub', 'sync.json'), 'utf8')) as {
			recantSyncVersion?: unknown;
		};
		assert.equal(written.recantSyncVersion, 1);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
