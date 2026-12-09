import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createNotice } from '../src/notice.js';
import { SqliteRegister } from '../src/sqlite.js';
import type { Alias } from '../src/types.js';

const sqliteAvailable = await import('node:sqlite').then(
	() => true,
	() => false,
);

const notice = createNotice({
	subject: '10.5555/sqlite.1',
	kind: 'retraction',
	date: '2024-01-10',
	evidenceUrl: 'https://doi.org/10.5555/sqlite.notice',
	issuerKind: 'publisher',
	issuerId: 'issuer:sqlite',
	recordedAt: '2024-02-01T00:00:00.000Z',
});

const alias: Alias = {
	from: 'https://doi.org/10.5555/sqlite.1',
	to: 'https://pubmed.ncbi.nlm.nih.gov/42/',
	kind: 'same-work',
	source: 'test',
};

test('SQLite register records, looks up, persists and stores aliases', { skip: !sqliteAvailable }, async () => {
	const dir = await mkdtemp(join(tmpdir(), 'recant-sqlite-'));
	try {
		const path = join(dir, 'notices.sqlite');
		const register = SqliteRegister.openSync(path);
		assert.equal(await register.size(), 0);
		assert.deepEqual(await register.lookup([notice.subject]), []);
		assert.equal((await register.record(notice)).status, 'recorded');
		assert.equal((await register.record(notice)).status, 'duplicate');
		assert.equal(await register.size(), 1);
		assert.deepEqual(await register.lookup([notice.subject]), [notice]);
		assert.equal(await register.recordAliases([alias]), 1);
		assert.equal(await register.recordAliases([alias]), 0);
		assert.equal(await register.aliasCount(), 1);
		assert.deepEqual(await register.aliases(['https://pubmed.ncbi.nlm.nih.gov/42/']), [alias]);
		const info = await register.info();
		assert.equal(info.backend, 'sqlite');
		assert.ok(info.lastModified);
		register.close();

		const reopened = SqliteRegister.openSync(path);
		assert.deepEqual(await reopened.lookup([notice.subject]), [notice]);
		assert.deepEqual(await reopened.aliases([alias.from]), [alias]);
		reopened.close();
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('SQLite keeps the strongest observation on an id collision', { skip: !sqliteAvailable }, async () => {
	const dir = await mkdtemp(join(tmpdir(), 'recant-sqlite-'));
	try {
		const path = join(dir, 'collide.sqlite');
		const community = createNotice({
			subject: '10.5555/sqlite.collide',
			kind: 'retraction',
			date: '2024-01-10',
			evidenceUrl: 'https://example.com/notice',
			issuerKind: 'community',
			issuerId: 'issuer:shared',
			recordedAt: '2024-01-01T00:00:00.000Z',
		});
		const publisher = createNotice({
			subject: '10.5555/sqlite.collide',
			kind: 'retraction',
			date: '2024-01-10',
			evidenceUrl: 'https://example.com/notice',
			issuerKind: 'publisher',
			issuerId: 'issuer:shared',
			recordedAt: '2024-01-02T00:00:00.000Z',
		});
		assert.equal(community.id, publisher.id);
		const register = SqliteRegister.openSync(path);
		assert.equal((await register.record(community)).status, 'recorded');
		assert.equal((await register.record(publisher)).status, 'replaced');
		assert.equal((await register.lookup([community.subject]))[0]?.issuer.kind, 'publisher');
		register.close();
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('SQLite recordMany batches inserts and collision rules', { skip: !sqliteAvailable }, async () => {
	const dir = await mkdtemp(join(tmpdir(), 'recant-sqlite-'));
	try {
		const path = join(dir, 'batch.sqlite');
		const other = createNotice({
			subject: '10.5555/sqlite.2',
			kind: 'correction',
			date: '2024-02-01',
			evidenceUrl: 'https://example.com/correction',
			issuerKind: 'journal',
			issuerId: 'issuer:journal',
			recordedAt: '2024-02-02T00:00:00.000Z',
		});
		const register = SqliteRegister.openSync(path);
		try {
			assert.deepEqual(await register.recordMany([notice, other]), {
				recorded: 2,
				replaced: 0,
				duplicates: 0,
			});
			assert.deepEqual(await register.recordMany([notice, other]), {
				recorded: 0,
				replaced: 0,
				duplicates: 2,
			});
			// Same id, stronger claimed issuer kind: the batch keeps the strong one.
			const community = createNotice({
				subject: '10.5555/sqlite.batch',
				kind: 'retraction',
				date: '2024-01-10',
				evidenceUrl: 'https://example.com/batch',
				issuerKind: 'community',
				issuerId: 'issuer:batch',
				recordedAt: '2024-01-01T00:00:00.000Z',
			});
			const publisher = createNotice({
				subject: '10.5555/sqlite.batch',
				kind: 'retraction',
				date: '2024-01-10',
				evidenceUrl: 'https://example.com/batch',
				issuerKind: 'publisher',
				issuerId: 'issuer:batch',
				recordedAt: '2024-01-02T00:00:00.000Z',
			});
			assert.deepEqual(await register.recordMany([community, publisher]), {
				recorded: 1,
				replaced: 1,
				duplicates: 0,
			});
			assert.equal((await register.lookup([community.subject]))[0]?.issuer.kind, 'publisher');
		} finally {
			register.close();
		}
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('SQLite recordMany chunks more than one statement and stays idempotent', { skip: !sqliteAvailable }, async () => {
	const dir = await mkdtemp(join(tmpdir(), 'recant-sqlite-'));
	try {
		const register = SqliteRegister.openSync(join(dir, 'chunks.sqlite'));
		const notices = Array.from({ length: 250 }, (_, index) =>
			createNotice({
				subject: `10.5555/sqlite.chunk.${index}`,
				kind: 'retraction',
				date: '2024-01-10',
				evidenceUrl: `https://doi.org/10.5555/sqlite.chunk.notice.${index}`,
				issuerKind: 'publisher',
				issuerId: 'issuer:chunk',
				recordedAt: '2024-02-01T00:00:00.000Z',
			}),
		);
		assert.deepEqual(await register.recordMany(notices), {
			recorded: 250,
			replaced: 0,
			duplicates: 0,
		});
		assert.equal(await register.size(), 250);
		assert.deepEqual(await register.recordMany(notices), {
			recorded: 0,
			replaced: 0,
			duplicates: 250,
		});
		register.close();
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('a SQLite store with a different format is rejected', { skip: !sqliteAvailable }, async () => {
	const dir = await mkdtemp(join(tmpdir(), 'recant-sqlite-'));
	try {
		const path = join(dir, 'legacy.sqlite');
		const register = SqliteRegister.openSync(path);
		register.close();
		const { DatabaseSync } = await import('node:sqlite');
		const db = new DatabaseSync(path);
		db.exec("UPDATE meta SET value = '0' WHERE key = 'format'");
		db.close();
		assert.throws(() => SqliteRegister.openSync(path), /Delete the database and re-import/);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
