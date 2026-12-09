import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createNotice } from '../src/notice.js';
import { LocalRegister } from '../src/register.js';
import { createTrustRegistry } from '../src/trust.js';
import { createRecantModule, RECANT_WORKSPACE_MODULE } from '../src/workspace.js';

const notice = createNotice({
	subject: '10.5555/workspace.1',
	kind: 'retraction',
	date: '2024-01-10',
	evidenceUrl: 'https://doi.org/10.5555/workspace.notice',
	issuerKind: 'publisher',
	issuerId: 'issuer:workspace',
	recordedAt: '2024-02-01T00:00:00.000Z',
});

const trust = createTrustRegistry([
	{ issuerId: 'issuer:workspace', tier: 'tier-1', scopes: ['global'], name: 'Workspace Press' },
]);

test('the Workspace adapter is read-only and exposes only checkSources', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'recant-workspace-'));
	try {
		const register = new LocalRegister(join(dir, 'notices.jsonl'));
		await register.record(notice);
		const module = createRecantModule({ register, trust });
		assert.equal(module.descriptor.readOnly, true);
		assert.deepEqual(module.descriptor.tools, ['check_sources']);
		assert.deepEqual(module.descriptor.writes, []);
		assert.equal(module.descriptor.transport, 'in-process');
		assert.deepEqual(Object.keys(module).sort(), ['checkSources', 'descriptor']);
		assert.equal('record' in module, false);
		assert.equal('serve' in module, false);
		assert.equal('listen' in module, false);
		assert.deepEqual(module.descriptor, RECANT_WORKSPACE_MODULE);

		const result = await module.checkSources({ identifiers: ['10.5555/workspace.1'] });
		assert.equal(result.results[0]!.verdict, 'do-not-cite');
		assert.equal(result.results[0]!.coverage.sources.includes('local'), true);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
