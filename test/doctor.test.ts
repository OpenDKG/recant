import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { formatDoctor, runDoctor } from '../src/doctor.js';
import { createNotice } from '../src/notice.js';
import { LocalRegister } from '../src/register.js';
import { SqliteRegister } from '../src/sqlite.js';
import { TrustStore } from '../src/trust.js';

const sqliteAvailable = await import('node:sqlite').then(
	() => true,
	() => false,
);

const notice = createNotice({
	subject: '10.5555/doctor.1',
	kind: 'retraction',
	date: '2024-01-10',
	evidenceUrl: 'https://doi.org/10.5555/doctor.notice',
	issuerKind: 'publisher',
	issuerId: 'issuer:test',
	recordedAt: '2024-02-01T00:00:00.000Z',
});

test('a healthy local store, alias file and trust file pass doctor', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'recant-doctor-'));
	try {
		const store = join(dir, 'notices.jsonl');
		const trust = join(dir, 'trust.json');
		const register = new LocalRegister(store);
		await register.record(notice);
		await register.recordAliases([
			{
				from: 'https://doi.org/10.5555/doctor.1',
				to: 'https://pubmed.ncbi.nlm.nih.gov/1/',
				kind: 'same-work',
			},
		]);
		await new TrustStore(trust).add({ issuerId: 'issuer:test', tier: 'tier-1', scopes: ['global'] });

		const report = await runDoctor({
			RECANT_BACKEND: 'local',
			RECANT_STORE: store,
			RECANT_TRUST: trust,
			RECANT_ISSUER_ID: 'local:doctor',
		});
		assert.equal(report.ok, true);
		assert.equal(report.counts?.notices, 1);
		assert.equal(report.counts?.aliases, 1);
		assert.equal(report.counts?.trustEntries, 1);
		assert.match(formatDoctor(report), /OK +store: 1 notice/);
		assert.match(formatDoctor(report), /OK +identity: RECANT_ISSUER_ID is local:doctor/);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('a v0.1.0 store fails doctor with the re-import reason', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'recant-doctor-'));
	try {
		const store = join(dir, 'notices.jsonl');
		await writeFile(store, `${JSON.stringify(notice)}\n`, 'utf8');
		const report = await runDoctor({
			RECANT_BACKEND: 'local',
			RECANT_STORE: store,
			RECANT_TRUST: join(dir, 'missing-trust.json'),
			RECANT_ISSUER_ID: 'local:doctor',
		});
		assert.equal(report.ok, false);
		assert.match(report.checks.find((c) => c.name === 'store')!.detail, /delete.*re-import/is);
		assert.match(formatDoctor(report), /FAIL store/);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('a malformed trust file fails doctor', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'recant-doctor-'));
	try {
		const trust = join(dir, 'trust.json');
		await writeFile(trust, '{"version":1,"entries":"nope"}', 'utf8');
		const report = await runDoctor({
			RECANT_BACKEND: 'local',
			RECANT_STORE: join(dir, 'missing.jsonl'),
			RECANT_TRUST: trust,
			RECANT_ISSUER_ID: 'local:doctor',
		});
		assert.equal(report.ok, false);
		assert.match(report.checks.find((c) => c.name === 'trust')!.detail, /registry/);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('the SQLite backend passes doctor and reports counts', { skip: !sqliteAvailable }, async () => {
	const dir = await mkdtemp(join(tmpdir(), 'recant-doctor-'));
	try {
		const db = join(dir, 'notices.sqlite');
		const register = SqliteRegister.openSync(db);
		await register.record(notice);
		register.close();
		const report = await runDoctor({
			RECANT_BACKEND: 'sqlite',
			RECANT_DB: db,
			RECANT_TRUST: join(dir, 'missing-trust.json'),
			RECANT_ISSUER_ID: 'local:doctor',
		});
		assert.equal(report.ok, true);
		assert.equal(report.counts?.notices, 1);
		assert.equal(report.counts?.aliases, 0);
		assert.match(formatDoctor(report), /SQLite format accepted/);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('a missing identity is not a failure; an invalid backend and missing DKG config are', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'recant-doctor-'));
	try {
		const report = await runDoctor({
			RECANT_BACKEND: 'local',
			RECANT_STORE: join(dir, 'missing.jsonl'),
			RECANT_TRUST: join(dir, 'missing-trust.json'),
			RECANT_IDENTITY: join(dir, 'missing-identity.json'),
		});
		assert.equal(report.ok, true);
		assert.match(report.checks.find((c) => c.name === 'identity')!.detail, /not created yet/);

		const bad = await runDoctor({ RECANT_BACKEND: 'nope' });
		assert.equal(bad.ok, false);
		assert.match(bad.checks.find((c) => c.name === 'backend')!.detail, /must be local, sqlite or dkg/);

		const dkg = await runDoctor({ RECANT_BACKEND: 'dkg' });
		assert.equal(dkg.ok, false);
		assert.match(dkg.checks.find((c) => c.name === 'dkg config')!.detail, /DKG_CONTEXT_GRAPH/);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('doctor does not create a missing SQLite database and handles blank RECANT_BACKEND', { skip: !sqliteAvailable }, async () => {
	const dir = await mkdtemp(join(tmpdir(), 'recant-doctor-'));
	try {
		const db = join(dir, 'not-created-yet', 'notices.sqlite');
		const report = await runDoctor({
			RECANT_BACKEND: '   ',
			RECANT_DB: db,
			RECANT_TRUST: join(dir, 'missing-trust.json'),
			RECANT_ISSUER_ID: 'local:doctor',
		});
		assert.equal(report.ok, true);
		assert.equal(report.backend, 'sqlite');
		assert.equal(report.counts?.notices, 0);
		assert.equal(existsSync(db), false);
		assert.match(report.checks.find((c) => c.name === 'store')!.detail, /not created yet/);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
