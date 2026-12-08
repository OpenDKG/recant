import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
	authorityOf,
	createTrustRegistry,
	normalizeScope,
	scopeMatches,
	TIER_WEIGHT,
	TrustStore,
} from '../src/trust.js';

const notice = {
	subject: 'https://doi.org/10.1038/nature14539',
	subjectIssn: '0140-6736',
	issuer: { kind: 'publisher' as const, id: 'issuer:nature' },
};

test('scopes are validated and normalised', () => {
	assert.equal(normalizeScope('GLOBAL'), 'global');
	assert.equal(normalizeScope('doi:10.1038'), 'doi:10.1038');
	assert.equal(normalizeScope('doi:https://doi.org/10.1038/'), 'doi:10.1038');
	assert.equal(normalizeScope('issn:0140-6736'), 'issn:0140-6736');
	assert.throws(() => normalizeScope('publisher:nature'), /must be global/);
	assert.throws(() => normalizeScope('doi:not-a-prefix'), /must be global/);
});

test('DOI prefix and ISSN scopes match only their subject', () => {
	assert.equal(scopeMatches('global', notice), true);
	assert.equal(scopeMatches('doi:10.1038', notice), true);
	assert.equal(scopeMatches('doi:10.1016', notice), false);
	assert.equal(scopeMatches('issn:0140-6736', notice), true);
	assert.equal(scopeMatches('issn:9999-9999', notice), false);
});

test('unregistered and out-of-scope issuers lose tier-1 authority', () => {
	const scoped = createTrustRegistry([
		{ issuerId: 'issuer:nature', tier: 'tier-1', scopes: ['doi:10.1016'], name: 'Nature' },
	]);
	const out = authorityOf(notice, scoped);
	assert.equal(out.tier, 'tier-3');
	assert.equal(out.weight, TIER_WEIGHT['tier-3']);
	assert.equal(out.registered, true);
	assert.equal(out.outOfScope, true);

	const unknown = authorityOf({ ...notice, issuer: { kind: 'publisher', id: 'issuer:unknown' } }, scoped);
	assert.equal(unknown.registered, false);
	assert.equal(unknown.inScope, false);

	const inScope = authorityOf(notice, createTrustRegistry([
		{ issuerId: 'issuer:nature', tier: 'tier-1', scopes: ['global'], name: 'Nature' },
	]));
	assert.equal(inScope.tier, 'tier-1');
	assert.equal(inScope.weight, 1);
	assert.equal(inScope.displayName, 'Nature');
});

test('trust store persists entries and replaces an issuer on re-add', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'recant-trust-'));
	try {
		const path = join(dir, 'trust.json');
		const store = new TrustStore(path);
		assert.deepEqual(await store.list(), []);
		await store.add({ issuerId: 'issuer:nature', tier: 'tier-2', scopes: ['doi:10.1038'], name: 'Nature' });
		await store.add({ issuerId: 'issuer:nature', tier: 'tier-1', scopes: [], name: 'Nature' });
		const entries = await new TrustStore(path).list();
		assert.deepEqual(entries, [{ issuerId: 'issuer:nature', tier: 'tier-1', scopes: ['global'], name: 'Nature' }]);
		assert.match(await readFile(path, 'utf8'), /"version": 1/);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
