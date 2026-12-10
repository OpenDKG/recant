import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { handleMessage, PROTOCOL_VERSION, safeEvidenceUrl } from '../src/mcp.js';
import { createNotice } from '../src/notice.js';
import type { Register } from '../src/register.js';
import { createTrustRegistry, emptyTrustRegistry } from '../src/trust.js';

const require = createRequire(import.meta.url);
const PACKAGE_VERSION = (require('../../package.json') as { version: string }).version;

const notice = createNotice({
	subject: 'arXiv:2101.01234',
	kind: 'withdrawal',
	date: '2024-03-01',
	evidenceUrl: 'https://arxiv.org/abs/2101.01234v3',
	issuerKind: 'author',
	issuerId: 'issuer:arxiv-author',
	recordedAt: '2024-03-02T00:00:00.000Z',
});

const register: Register = {
	async record() {
		throw new Error('read-only in this test');
	},
	async lookup(subjects) {
		return [notice].filter((n) => subjects.includes(n.subject));
	},
};

const trust = createTrustRegistry([
	{ issuerId: 'issuer:arxiv-author', tier: 'tier-1', scopes: ['global'], name: 'arXiv author' },
]);

const call = (message: unknown) => handleMessage(register, message, { trust });

test('initialize and tools/list', async () => {
	const init: any = await call({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
	assert.equal(init.result.protocolVersion, PROTOCOL_VERSION);
	assert.equal(init.result.serverInfo.version, PACKAGE_VERSION);
	const list: any = await call({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
	assert.deepEqual(list.result.tools.map((t: any) => t.name), ['check_sources']);
	assert.equal(list.result.tools[0].annotations.readOnlyHint, true);
});

test('notifications get no reply; unknown methods get -32601', async () => {
	assert.equal(await call({ jsonrpc: '2.0', method: 'notifications/initialized' }), undefined);
	const res: any = await call({ jsonrpc: '2.0', id: 3, method: 'resources/list' });
	assert.equal(res.error.code, -32601);
	const bad: any = await call({ hello: 'world' });
	assert.equal(bad.error.code, -32600);
});

test('check_sources returns readable text and structured results', async () => {
	const res: any = await call({
		jsonrpc: '2.0',
		id: 4,
		method: 'tools/call',
		params: { name: 'check_sources', arguments: { text: 'Based on https://arxiv.org/pdf/2101.01234v1' } },
	});
	assert.match(res.result.content[0].text, /DO NOT CITE.*arxiv:2101\.01234/s);
	assert.equal(res.result.structuredContent.results[0].verdict, 'do-not-cite');
});

test('check_sources with no input is a tool error, and there is no write tool', async () => {
	const res: any = await call({
		jsonrpc: '2.0',
		id: 5,
		method: 'tools/call',
		params: { name: 'check_sources', arguments: {} },
	});
	assert.equal(res.result.isError, true);
	const write: any = await call({
		jsonrpc: '2.0',
		id: 6,
		method: 'tools/call',
		params: { name: 'record_notice', arguments: {} },
	});
	assert.equal(write.error.code, -32602);
});

test('safeEvidenceUrl blocks local, link-local, metadata and IPv6 private hosts', () => {
	assert.equal(safeEvidenceUrl('https://doi.org/10.5555/ok'), 'https://doi.org/10.5555/ok');
	for (const blocked of [
		'https://localhost/notice',
		'https://127.0.0.1/notice',
		'https://0.0.0.0/notice',
		'https://169.254.169.254/latest/meta-data',
		'https://[::1]/notice',
		'https://[fe80::1]/notice',
		'https://[fd12:3456::1]/notice',
		'https://printer.local/notice',
		'https://metadata.google.internal/notice',
	]) {
		assert.equal(safeEvidenceUrl(blocked), undefined, `expected ${blocked} to be rejected`);
	}
});

test('MCP reloads trust dynamically when given a trust loader', async () => {
	let current = emptyTrustRegistry();
	const opts = { trust: async () => current };
	const first: any = await handleMessage(
		register,
		{ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'check_sources', arguments: { identifiers: ['arXiv:2101.01234'] } } },
		opts,
	);
	assert.equal(first.result.structuredContent.results[0].verdict, 'caution');

	current = trust;
	const second: any = await handleMessage(
		register,
		{ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'check_sources', arguments: { identifiers: ['arXiv:2101.01234'] } } },
		opts,
	);
	assert.equal(second.result.structuredContent.results[0].verdict, 'do-not-cite');
});
