import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

function run(args: string[]) {
	return spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
}

test('--version, -v and version print the package version and exit 0', async () => {
	const pkg = JSON.parse(
		await readFile(new URL('../../package.json', import.meta.url), 'utf8'),
	) as { version: string };
	for (const flag of ['--version', '-v', 'version']) {
		const result = run([flag]);
		assert.equal(result.status, 0, `${flag}: ${result.stderr}`);
		assert.equal(result.stdout.trim(), pkg.version);
	}
});

test('per-command --help and -h print usage and exit 0', () => {
	for (const args of [['check', '--help'], ['add', '--help'], ['check', '-h']]) {
		const result = run(args);
		assert.equal(result.status, 0, `${args.join(' ')}: ${result.stderr}`);
		assert.match(result.stdout, /Usage:/);
	}
});

test('an unknown command still exits 2', () => {
	const result = run(['frobnicate']);
	assert.equal(result.status, 2);
	assert.match(result.stderr, /Unknown command "frobnicate"/);
});
