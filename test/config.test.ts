import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
	defaultBackend,
	jsonlStoreShadowError,
	registerFromEnv,
	sqliteBackendAvailable,
} from '../src/config.js';
import { LocalRegister } from '../src/register.js';
import { SqliteRegister } from '../src/sqlite.js';

const sqliteAvailable = await import('node:sqlite').then(
	() => true,
	() => false,
);

test('the default backend is SQLite when node:sqlite is available', () => {
	assert.equal(sqliteBackendAvailable(), sqliteAvailable);
	assert.equal(defaultBackend(), sqliteAvailable ? 'sqlite' : 'local');
});

test('an explicit local backend still returns a JSONL register', () => {
	const register = registerFromEnv({ RECANT_BACKEND: 'local', RECANT_STORE: '.recant/not-there.jsonl' });
	assert.ok(register instanceof LocalRegister);
});

test('an explicit SQLite backend returns a SQLite register', { skip: !sqliteAvailable }, async () => {
	const dir = await mkdtemp(join(tmpdir(), 'recant-config-'));
	try {
		const register = registerFromEnv({ RECANT_BACKEND: 'sqlite', RECANT_DB: join(dir, 'notices.sqlite') });
		assert.ok(register instanceof SqliteRegister);
		(register as SqliteRegister).close();
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('the new default refuses to shadow an existing JSONL store', { skip: !sqliteAvailable }, async () => {
	const dir = await mkdtemp(join(tmpdir(), 'recant-config-'));
	try {
		const jsonl = join(dir, 'notices.jsonl');
		const db = join(dir, 'notices.sqlite');
		await writeFile(jsonl, '{"recantStoreVersion":1}\n', 'utf8');
		const env = { RECANT_STORE: jsonl, RECANT_DB: db };
		assert.match(jsonlStoreShadowError(env) ?? '', /JSONL store exists/);
		assert.throws(() => registerFromEnv(env), /JSONL store exists/);
		assert.equal(jsonlStoreShadowError({ ...env, RECANT_BACKEND: 'local' }), undefined);
		assert.equal(jsonlStoreShadowError({ ...env, RECANT_BACKEND: 'sqlite' }), undefined);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
