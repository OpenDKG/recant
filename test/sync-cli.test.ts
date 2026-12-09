import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const fixture = fileURLToPath(new URL('../../test/fixtures/retraction-watch-sample.csv', import.meta.url));

test('CLI sync records a cursor and a run, then skips the unchanged file', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'recant-sync-cli-'));
	try {
		const env = {
			...process.env,
			RECANT_BACKEND: 'local',
			RECANT_STORE: join(dir, 'notices.jsonl'),
			RECANT_SYNC: join(dir, 'sync'),
			RECANT_TRUST: join(dir, 'trust.json'),
			RECANT_IDENTITY: join(dir, 'identity.json'),
		};
		const run = (args: string[]) => spawnSync(process.execPath, [cli, ...args], { env, encoding: 'utf8' });

		const first = run(['sync', 'retraction-watch', '--file', fixture]);
		assert.equal(first.status, 0, first.stderr);
		const report = JSON.parse(first.stdout) as {
			notices: number;
			recorded: number;
			cursorAdvanced: boolean;
			quarantined: number;
		};
		assert.equal(report.notices, 3);
		assert.equal(report.recorded, 3);
		assert.equal(report.cursorAdvanced, true);
		assert.equal(report.quarantined, 2);

		const status = run(['sync', 'status', '--json']);
		assert.equal(status.status, 0, status.stderr);
		const state = JSON.parse(status.stdout) as {
			cursors: Array<{ source: string; cursor?: string }>;
			runs: Array<{ notices: number }>;
			quarantine: unknown[];
		};
		assert.equal(state.cursors[0]!.source, 'retraction-watch');
		assert.ok(state.cursors[0]!.cursor);
		assert.equal(state.runs.length, 1);
		assert.equal(state.quarantine.length, 2);

		const second = run(['sync', 'retraction-watch', '--file', fixture]);
		assert.equal(second.status, 0, second.stderr);
		assert.equal(JSON.parse(second.stdout).skipped, 'file unchanged');

		const dry = run(['sync', 'retraction-watch', '--file', fixture, '--force', '--dry-run']);
		assert.equal(dry.status, 0, dry.stderr);
		const dryReport = JSON.parse(dry.stdout) as { notices: number; dryRun: boolean };
		assert.equal(dryReport.notices, 3);
		assert.equal(dryReport.dryRun, true);

		const afterDry = JSON.parse(run(['sync', 'status', '--json']).stdout) as { runs: unknown[] };
		assert.equal(afterDry.runs.length, 2);
		assert.match(run(['sync', 'status']).stdout, /^source\tcursor/m);
		assert.match(run(['sync', 'status']).stdout, /retraction-watch\t/);

		const bad = run(['sync', 'unknown']);
		assert.equal(bad.status, 2);
		assert.match(bad.stderr, /unknown sync source/);

		const badSince = run(['sync', 'pubmed', '--since', '01/06/2024']);
		assert.equal(badSince.status, 2);
		assert.match(badSince.stderr, /since must be YYYY-MM-DD/);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
