import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
	defaultBackend,
	identityPathFromEnv,
	jsonlStoreShadowError,
	registerFromEnv,
	sqliteBackendAvailable,
	stateDirFromEnv,
	trustPathFromEnv,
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

test('trust and identity defaults follow an explicit local store', () => {
	const env = { RECANT_BACKEND: 'local', RECANT_STORE: join('data', 'notices.jsonl') };
	assert.equal(trustPathFromEnv(env), join('data', 'trust.json'));
	assert.equal(identityPathFromEnv(env), join('data', 'identity.json'));
});

test('trust and identity defaults follow an explicit sqlite db', () => {
	const env = { RECANT_BACKEND: 'sqlite', RECANT_DB: join('state', 'notices.sqlite') };
	assert.equal(trustPathFromEnv(env), join('state', 'trust.json'));
	assert.equal(identityPathFromEnv(env), join('state', 'identity.json'));
});

test('state defaults stay in .recant when no store path is explicit', () => {
	assert.equal(stateDirFromEnv({}), '.recant');
	assert.equal(trustPathFromEnv({}), join('.recant', 'trust.json'));
	assert.equal(identityPathFromEnv({}), join('.recant', 'identity.json'));
});

test('explicit RECANT_TRUST and RECANT_IDENTITY always win over derivation', () => {
	const env = {
		RECANT_BACKEND: 'local',
		RECANT_STORE: join('data', 'notices.jsonl'),
		RECANT_TRUST: join('elsewhere', 'my-trust.json'),
		RECANT_IDENTITY: join('elsewhere', 'my-identity.json'),
	};
	assert.equal(trustPathFromEnv(env), join('elsewhere', 'my-trust.json'));
	assert.equal(identityPathFromEnv(env), join('elsewhere', 'my-identity.json'));
});

test('the local backend derives state from RECANT_STORE even when RECANT_DB is also set', () => {
	const env = {
		RECANT_BACKEND: 'local',
		RECANT_STORE: join('a', 'notices.jsonl'),
		RECANT_DB: join('b', 'notices.sqlite'),
	};
	assert.equal(stateDirFromEnv(env), 'a');
	assert.equal(trustPathFromEnv(env), join('a', 'trust.json'));
});

test('a bare store filename derives state in the current directory', () => {
	assert.equal(trustPathFromEnv({ RECANT_BACKEND: 'local', RECANT_STORE: 'notices.jsonl' }), 'trust.json');
});
