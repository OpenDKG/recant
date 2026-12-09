import assert from 'node:assert/strict';
import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkSources, formatCheck } from '../src/check.js';
import { DkgClient } from '../src/dkg.js';
import { createNotice } from '../src/notice.js';
import { noticeToQuads, type Quad } from '../src/rdf.js';
import { DkgRegister, kaName, LocalRegister } from '../src/register.js';
import { LocalSyncStore } from '../src/sync.js';
import { createTrustRegistry } from '../src/trust.js';
import type { Alias } from '../src/types.js';

const notice = createNotice({
	subject: '10.5555/abc.123',
	kind: 'retraction',
	date: '2024-01-10',
	evidenceUrl: 'https://doi.org/10.5555/retraction.1',
	issuerKind: 'publisher',
	issuerId: 'issuer:example-press',
	issuerName: 'Example Press',
	reason: 'image duplication',
	recordedAt: '2024-02-01T00:00:00.000Z',
});

const trust = createTrustRegistry([
	{ issuerId: 'issuer:example-press', tier: 'tier-1', scopes: ['global'], name: 'Example Press' },
]);

test('local register is append-only and deduplicates', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'recant-'));
	try {
		const path = join(dir, 'nested', 'notices.jsonl');
		const reg = new LocalRegister(path);
		assert.equal((await reg.record(notice)).status, 'recorded');
		assert.equal((await reg.record(notice)).status, 'duplicate');
		const fresh = new LocalRegister(path);
		assert.deepEqual(await fresh.lookup(['https://doi.org/10.5555/abc.123']), [notice]);
		const lines = (await readFile(path, 'utf8')).trim().split('\n');
		assert.equal(lines.length, 2);
		assert.deepEqual(JSON.parse(lines[0]!), { recantStoreVersion: 1 });
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('an id collision keeps the strongest observation, in either write order', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'recant-'));
	try {
		const shared = {
			subject: '10.5555/collide',
			kind: 'retraction',
			date: '2024-01-01',
			evidenceUrl: 'https://example.com/notice',
			issuerId: 'issuer:shared',
		};
		const community = createNotice({ ...shared, issuerKind: 'community', recordedAt: '2024-01-01T00:00:00.000Z' });
		const publisher = createNotice({ ...shared, issuerKind: 'publisher', recordedAt: '2024-01-02T00:00:00.000Z' });
		assert.equal(community.id, publisher.id);

		const first = new LocalRegister(join(dir, 'a.jsonl'));
		assert.equal((await first.record(community)).status, 'recorded');
		assert.equal((await first.record(publisher)).status, 'replaced');
		assert.equal((await first.lookup([community.subject]))[0]?.issuer.kind, 'publisher');
		assert.equal((await new LocalRegister(join(dir, 'a.jsonl')).lookup([community.subject]))[0]?.issuer.kind, 'publisher');

		const second = new LocalRegister(join(dir, 'b.jsonl'));
		assert.equal((await second.record(publisher)).status, 'recorded');
		assert.equal((await second.record(community)).status, 'duplicate');
		assert.equal((await second.lookup([community.subject]))[0]?.issuer.kind, 'publisher');
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('checkSources attaches coverage and flags uncovered or out-of-scope results', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'recant-'));
	try {
		const reg = new LocalRegister(join(dir, 'notices.jsonl'));
		await reg.record(notice);

		const result = await checkSources(
			reg,
			{ identifiers: ['10.5555/abc.123', 'https://example.com/blog'] },
			{ trust },
		);
		const doi = result.results.find((r) => r.input.scheme === 'doi')!;
		assert.deepEqual(doi.coverage.sources, ['local']);
		assert.equal(doi.coverage.entityType, 'paper');
		assert.equal(doi.coverage.venueInCoverage, true);
		assert.ok(doi.coverage.lastSyncedAt);
		assert.equal(doi.coverage.outOfScope, false);
		const url = result.results.find((r) => r.input.scheme === 'url')!;
		assert.equal(url.coverage.entityType, 'other');
		assert.equal(url.coverage.venueInCoverage, false);
		assert.match(formatCheck(result), /coverage: source type not covered \(papers only\)/);

		const scoped = createTrustRegistry([
			{ issuerId: 'issuer:example-press', tier: 'tier-1', scopes: ['doi:10.1038'], name: 'Example Press' },
		]);
		const out = await checkSources(reg, { identifiers: ['10.5555/abc.123'] }, { trust: scoped });
		assert.equal(out.results[0]!.coverage.outOfScope, true);
		assert.match(formatCheck(out), /coverage: issuer authority is out of scope/);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('coverage includes per-source sync freshness', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'recant-'));
	try {
		const reg = new LocalRegister(join(dir, 'notices.jsonl'));
		await reg.record(notice);
		const sync = new LocalSyncStore(join(dir, 'sync'));
		await sync.saveCursor({
			source: 'pubmed',
			cursor: '2030-01-01',
			updatedAt: '2030-01-01T00:00:00.000Z',
			lastRunId: 'sync:coverage',
		});
		const result = await checkSources(reg, { identifiers: ['10.5555/abc.123'] }, { trust, sync });
		const coverage = result.results[0]!.coverage;
		assert.ok(coverage.sources.includes('pubmed'));
		assert.deepEqual(coverage.sourceSync, [
			{ source: 'pubmed', lastSyncedAt: '2030-01-01T00:00:00.000Z', cursor: '2030-01-01' },
		]);
		assert.equal(coverage.lastSyncedAt, '2030-01-01T00:00:00.000Z');
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('same-work aliases expand at lookup and report matchedViaAlias', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'recant-'));
	try {
		const path = join(dir, 'notices.jsonl');
		const reg = new LocalRegister(path);
		await reg.record(notice);
		const alias: Alias = {
			from: 'https://doi.org/10.5555/abc.123',
			to: 'https://pubmed.ncbi.nlm.nih.gov/999/',
			kind: 'same-work',
			source: 'test',
		};
		assert.equal(await reg.recordAliases([alias]), 1);
		assert.equal(await reg.recordAliases([alias]), 0);
		assert.deepEqual(await new LocalRegister(path).aliases(['https://pubmed.ncbi.nlm.nih.gov/999/']), [alias]);

		const result = await checkSources(reg, { identifiers: ['PMID 999'] }, { trust });
		assert.equal(result.results[0]!.verdict, 'do-not-cite');
		assert.deepEqual(result.results[0]!.matchedViaAlias, {
			iri: 'https://doi.org/10.5555/abc.123',
			kind: 'same-work',
		});
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('a running register reloads when the file changes', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'recant-'));
	try {
		const path = join(dir, 'notices.jsonl');
		const reg = new LocalRegister(path);
		assert.deepEqual(await reg.lookup([notice.subject]), []);

		await writeFile(path, `${JSON.stringify({ recantStoreVersion: 1 })}\n${JSON.stringify(notice)}\n`, 'utf8');
		assert.equal((await reg.lookup([notice.subject])).length, 1);

		const later = createNotice({
			subject: '10.5555/abc.123',
			kind: 'correction',
			date: '2024-03-01',
			evidenceUrl: 'https://example.com/correction',
			issuerKind: 'journal',
			issuerId: 'issuer:example-journal',
			recordedAt: '2024-03-02T00:00:00.000Z',
		});
		await new Promise((resolve) => setTimeout(resolve, 20));
		await appendFile(path, `${JSON.stringify(later)}\n`, 'utf8');

		const after = await reg.lookup([notice.subject]);
		assert.equal(after.length, 2);
		assert.ok(after.some((n) => n.id === later.id));
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('a v0.1.0 store is rejected with a delete-and-re-import message', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'recant-'));
	try {
		const path = join(dir, 'legacy.jsonl');
		await writeFile(path, `${JSON.stringify(notice)}\n`, 'utf8');
		await assert.rejects(new LocalRegister(path).lookup([notice.subject]), /delete.*re-import/is);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('a landing-page URL and its bare DOI produce one verdict row', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'recant-'));
	try {
		const result = await checkSources(new LocalRegister(join(dir, 'notices.jsonl')), {
			identifiers: [
				'https://link.springer.com/article/10.1007%2Fs00134-020-06050-1',
				'10.1007/s00134-020-06050-1',
			],
		});
		assert.equal(result.checked, 1);
		assert.equal(result.results.length, 1);
		assert.equal(result.results[0]!.input.scheme, 'doi');
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('checkSources over a draft answer ranks the retracted source first', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'recant-'));
	try {
		const reg = new LocalRegister(join(dir, 'n.jsonl'));
		await reg.record(notice);
		const result = await checkSources(reg, {
			text: 'Smith et al. (https://example.com/blog) built on doi:10.5555/ABC.123.',
			identifiers: ['not a source'],
		}, { trust });
		assert.equal(result.checked, 2);
		assert.deepEqual(result.unrecognised, ['not a source']);
		const text = formatCheck(result);
		assert.match(text, /^\[DO NOT CITE\] doi:10\.5555\/abc\.123/);
		assert.match(text, /\[NO NOTICES — not verified\] url:https:\/\/example\.com\/blog/);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

/** Fake DKG V10 node: just enough of the routes to exercise the register. */
function fakeNode() {
	const calls: { method: string; path: string; body: any; auth: string | null }[] = [];
	const assets = new Map<string, Quad[]>();
	const shared: Quad[] = [];
	const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
		const u = new URL(String(url));
		const body = init?.body ? JSON.parse(String(init.body)) : undefined;
		const auth = new Headers(init?.headers).get('authorization');
		calls.push({ method: init?.method ?? 'GET', path: u.pathname, body, auth });
		const json = (status: number, payload: unknown) => new Response(JSON.stringify(payload), { status });
		const m = /^\/api\/knowledge-assets\/([^/]+)\/(wm\/write|wm\/finalize|swm\/share)$/.exec(u.pathname);
		if (u.pathname === '/api/knowledge-assets') {
			if (assets.has(body.name)) return json(409, { error: 'exists' });
			assets.set(body.name, []);
			return json(200, { name: body.name });
		}
		if (m) {
			const name = decodeURIComponent(m[1]!);
			if (m[2] === 'wm/write') assets.get(name)!.push(...body.quads);
			if (m[2] === 'swm/share') {
				shared.push(...assets.get(name)!);
				return json(200, { swmShared: true });
			}
			return json(200, {});
		}
		if (u.pathname === '/api/query') {
			// Answer like a store would: one row per notice in shared memory.
			const ids = [...new Set(shared.map((q) => q.subject))];
			const get = (id: string, p: string) => shared.find((q) => q.subject === id && q.predicate.endsWith(p))?.object;
			return json(200, {
				result: {
					bindings: ids.map((id) => ({
						notice: id,
						about: get(id, '#about'),
						kind: get(id, '#kind'),
						date: get(id, 'datePublished'),
						evidence: get(id, 'wasDerivedFrom'),
						issuerKind: get(id, '#issuerKind'),
						issuerId: get(id, '#issuerId'),
						issuerName: get(id, 'publisher'),
						reason: get(id, 'description'),
						recordedAt: get(id, 'generatedAtTime'),
					})),
				},
			});
		}
		return json(404, { error: 'not found' });
	}) as typeof fetch;
	return { calls, fetchImpl };
}

test('DKG register: create, write, seal, share, then read back through SPARQL', async () => {
	const node = fakeNode();
	const reg = new DkgRegister(
		new DkgClient({ baseUrl: 'http://127.0.0.1:9200/', token: 't0k', contextGraphId: 'recant-test', fetchImpl: node.fetchImpl }),
	);
	assert.deepEqual(await reg.record(notice), { id: notice.id, status: 'recorded' });
	assert.deepEqual(
		node.calls.map((c) => c.path),
		[
			'/api/knowledge-assets',
			`/api/knowledge-assets/${kaName(notice)}/wm/write`,
			`/api/knowledge-assets/${kaName(notice)}/wm/finalize`,
			`/api/knowledge-assets/${kaName(notice)}/swm/share`,
		],
	);
	assert.ok(node.calls.every((c) => c.auth === 'Bearer t0k' && c.body.contextGraphId === 'recant-test'));
	assert.deepEqual(node.calls[1]!.body.quads, noticeToQuads(notice));

	assert.equal((await reg.record(notice)).status, 'duplicate');
	assert.deepEqual(await reg.lookup(['https://doi.org/10.5555/abc.123']), [notice]);
	const query = node.calls.at(-1)!;
	assert.equal(query.body.view, 'shared-working-memory');
	assert.match(query.body.sparql, /VALUES \?about/);
});

test('DKG share 409 with existingJobId is reported as pending, not resent', async () => {
	const fetchImpl = (async (url: string | URL) => {
		const path = new URL(String(url)).pathname;
		if (path.endsWith('/swm/share')) return new Response(JSON.stringify({ existingJobId: 'job-1' }), { status: 409 });
		return new Response('{}', { status: 200 });
	}) as typeof fetch;
	const reg = new DkgRegister(new DkgClient({ baseUrl: 'http://localhost:9200', contextGraphId: 'g', fetchImpl }));
	const r = await reg.record(notice);
	assert.equal(r.status, 'pending');
	assert.match(r.detail ?? '', /job-1/);
});

test('DKG share 200 without swmShared is an error, not success', async () => {
	const fetchImpl = (async () => new Response('{}', { status: 200 })) as typeof fetch;
	const reg = new DkgRegister(new DkgClient({ baseUrl: 'http://localhost:9200', contextGraphId: 'g', fetchImpl }));
	await assert.rejects(reg.record(notice), /without swmShared/);
});
