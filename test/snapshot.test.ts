import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createNotice } from '../src/notice.js';
import { LocalRegister } from '../src/register.js';
import {
	createSnapshot,
	formatSnapshot,
	formatSnapshotVerification,
	generateSnapshotKeyPair,
	SNAPSHOT_FORMAT,
	verifySnapshot,
} from '../src/snapshot.js';

const notice = createNotice({
	subject: '10.5555/snapshot.1',
	kind: 'retraction',
	date: '2024-01-10',
	evidenceUrl: 'https://doi.org/10.5555/snapshot.notice',
	issuerKind: 'publisher',
	issuerId: 'issuer:snapshot',
	recordedAt: '2024-02-01T00:00:00.000Z',
});

test('snapshot manifest counts and hashes the notice and alias files', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'recant-snapshot-'));
	try {
		const store = join(dir, 'notices.jsonl');
		const register = new LocalRegister(store);
		await register.record(notice);
		await register.recordAliases([
			{
				from: 'https://doi.org/10.5555/snapshot.1',
				to: 'https://pubmed.ncbi.nlm.nih.gov/7/',
				kind: 'same-work',
			},
		]);
		const { manifest, manifestPath } = await createSnapshot({
			outDir: join(dir, 'out'),
			store,
			now: new Date('2024-06-01T12:00:00.000Z'),
		});
		assert.equal(manifest.format, SNAPSHOT_FORMAT);
		assert.match(manifest.version, /^\d+\.\d+\.\d+/);
		assert.equal(manifest.backend, 'local');
		assert.equal(manifest.generatedAt, '2024-06-01T12:00:00.000Z');
		assert.deepEqual(manifest.counts, { notices: 1, aliases: 1 });
		const storeHash = createHash('sha256').update(await readFile(store)).digest('hex');
		const aliasHash = createHash('sha256')
			.update(await readFile(`${store}.aliases.jsonl`))
			.digest('hex');
		assert.equal(manifest.files.notices?.sha256, storeHash);
		assert.equal(manifest.files.aliases?.sha256, aliasHash);
		assert.deepEqual(JSON.parse(await readFile(manifestPath, 'utf8')).format, SNAPSHOT_FORMAT);
		assert.match(formatSnapshot(manifest, manifestPath), /snapshot recant-snapshot\/1/);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('a signed snapshot verifies with the embedded or pinned key and rejects tampering', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'recant-snapshot-'));
	try {
		const store = join(dir, 'notices.jsonl');
		const register = new LocalRegister(store);
		await register.record(notice);
		const keys = await generateSnapshotKeyPair(join(dir, 'keys'));
		const { manifestPath, signaturePath } = await createSnapshot({
			outDir: join(dir, 'out'),
			store,
			signKey: keys.privateKeyPath,
			now: new Date('2024-06-01T12:00:00.000Z'),
		});
		assert.ok(signaturePath);

		const embedded = await verifySnapshot(manifestPath);
		assert.equal(embedded.ok, true);
		assert.equal(embedded.keyId, keys.keyId);
		assert.match(formatSnapshotVerification(embedded), /SIGNATURE OK/);

		const pinned = await verifySnapshot(manifestPath, { publicKeyPath: keys.publicKeyPath });
		assert.equal(pinned.ok, true);

		const wrongKeys = await generateSnapshotKeyPair(join(dir, 'wrong'));
		const wrong = await verifySnapshot(manifestPath, { publicKeyPath: wrongKeys.publicKeyPath });
		assert.equal(wrong.ok, false);
		assert.match(wrong.reason ?? '', /signature does not verify/);

		const original = await readFile(manifestPath, 'utf8');
		await writeFile(manifestPath, original.replace('"notices": 1', '"notices": 2'), 'utf8');
		const tampered = await verifySnapshot(manifestPath);
		assert.equal(tampered.ok, false);
		assert.match(formatSnapshotVerification(tampered), /SIGNATURE FAILED/);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('CLI snapshot keygen, sign and verify round-trips', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'recant-snapshot-'));
	try {
		const store = join(dir, 'notices.jsonl');
		const register = new LocalRegister(store);
		await register.record(notice);
		const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
		const env = { ...process.env, RECANT_BACKEND: 'local', RECANT_STORE: store };
		const run = (args: string[]) => spawnSync(process.execPath, [cli, ...args], { env, encoding: 'utf8' });

		const keygen = run(['snapshot', 'keygen', '--out', join(dir, 'keys')]);
		assert.equal(keygen.status, 0, keygen.stderr);
		const keys = JSON.parse(keygen.stdout) as { privateKeyPath: string; publicKeyPath: string };
		const signed = run([
			'snapshot',
			'--out',
			join(dir, 'out'),
			'--sign-key',
			keys.privateKeyPath,
			'--json',
		]);
		assert.equal(signed.status, 0, signed.stderr);
		const report = JSON.parse(signed.stdout) as { manifestPath: string; signaturePath: string };
		assert.ok(report.signaturePath);

		const verified = run([
			'snapshot',
			'verify',
			report.manifestPath,
			'--public-key',
			keys.publicKeyPath,
			'--json',
		]);
		assert.equal(verified.status, 0, verified.stderr);
		assert.equal((JSON.parse(verified.stdout) as { ok: boolean }).ok, true);

		const original = await readFile(report.manifestPath, 'utf8');
		await writeFile(report.manifestPath, original.replace('"notices": 1', '"notices": 2'), 'utf8');
		const bad = run(['snapshot', 'verify', report.manifestPath, '--public-key', keys.publicKeyPath]);
		assert.equal(bad.status, 1);
		assert.match(bad.stdout, /SIGNATURE FAILED/);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('snapshot manifest records only basenames for store files', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'recant-snapshot-'));
	try {
		const store = join(dir, 'notices.jsonl');
		const register = new LocalRegister(store);
		await register.record(notice);
		const { manifest, manifestPath } = await createSnapshot({
			outDir: join(dir, 'out'),
			store,
			backend: 'local',
			now: new Date('2024-06-01T12:00:00.000Z'),
		});
		// The store was passed as an absolute path; only the basename may be
		// recorded, so a signed manifest does not leak the local layout.
		assert.equal(manifest.files.notices?.path, 'notices.jsonl');
		assert.ok(manifestPath.endsWith('manifest.json'));
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('a missing store produces an empty manifest instead of failing', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'recant-snapshot-'));
	try {
		const { manifest } = await createSnapshot({
			outDir: join(dir, 'out'),
			store: join(dir, 'missing.jsonl'),
			now: new Date('2024-06-01T12:00:00.000Z'),
		});
		assert.deepEqual(manifest.counts, { notices: 0, aliases: 0 });
		assert.equal(manifest.files.notices, undefined);
		assert.equal(manifest.files.aliases, undefined);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('snapshot refuses a non-local backend with a clear message', async () => {
	await assert.rejects(
		() => createSnapshot({ outDir: 'out', backend: 'sqlite' }),
		/snapshot currently supports the local JSONL backend only/,
	);
});

test('the CLI writes manifest.json', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'recant-snapshot-'));
	try {
		const store = join(dir, 'notices.jsonl');
		const register = new LocalRegister(store);
		await register.record(notice);
		const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
		const out = join(dir, 'out');
		const result = spawnSync(process.execPath, [cli, 'snapshot', '--out', out, '--json'], {
			encoding: 'utf8',
			env: {
				...process.env,
				RECANT_BACKEND: 'local',
				RECANT_STORE: store,
			},
		});
		assert.equal(result.status, 0, result.stderr);
		const manifest = JSON.parse(await readFile(join(out, 'manifest.json'), 'utf8')) as {
			counts: { notices: number };
		};
		assert.equal(manifest.counts.notices, 1);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
