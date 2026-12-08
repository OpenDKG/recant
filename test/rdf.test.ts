import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNotice } from '../src/notice.js';
import { bindingsToNotices, lookupSparql, NS, noticeToQuads, termValue } from '../src/rdf.js';

const notice = createNotice({
	subject: '10.5555/abc.123',
	kind: 'correction',
	date: '2024-01-10',
	evidenceUrl: 'https://example.com/corr',
	issuerKind: 'journal',
	issuerId: 'issuer:example-journal',
	issuerName: 'Journal "of" Examples',
	reason: 'Error in figure 2',
	replacement: '10.5555/abc.123.v2',
	reinstates: [`urn:recant:notice:${'a'.repeat(32)}`],
	recordedAt: '2024-02-01T00:00:00.000Z',
});

test('quads: IRIs bare, literals JSON-quoted', () => {
	const quads = noticeToQuads(notice);
	const about = quads.find((q) => q.predicate === `${NS.recant}about`);
	assert.equal(about?.object, 'https://doi.org/10.5555/abc.123');
	const publisher = quads.find((q) => q.predicate === `${NS.schema}publisher`);
	assert.equal(publisher?.object, '"Journal \\"of\\" Examples"');
	const issuerId = quads.find((q) => q.predicate === `${NS.recant}issuerId`);
	assert.equal(issuerId?.object, '"issuer:example-journal"');
	assert.ok(quads.every((q) => q.subject === notice.id));
});

test('lookup SPARQL refuses injection attempts', () => {
	assert.throws(() => lookupSparql(['https://x.org/a> } ; DROP ALL ; { <x']), /unsafe subject/);
	assert.throws(() => lookupSparql([]), /at least one/);
	const q = lookupSparql(['https://doi.org/10.5555/abc.123'], 99999);
	assert.match(q, /VALUES \?about \{ <https:\/\/doi\.org\/10\.5555\/abc\.123> \}/);
	assert.match(q, /LIMIT 10000$/);
});

test('term values in the shapes nodes return them', () => {
	assert.equal(termValue('"retraction"'), 'retraction');
	assert.equal(termValue('"2024-01-10"^^<http://www.w3.org/2001/XMLSchema#date>'), '2024-01-10');
	assert.equal(termValue('"a \\"quoted\\" word"@en'), 'a "quoted" word');
	assert.equal(termValue('<https://example.com/x>'), 'https://example.com/x');
	assert.equal(termValue({ type: 'uri', value: 'https://example.com/y' }), 'https://example.com/y');
	assert.equal(termValue(undefined), undefined);
});

function rowFor(n: typeof notice, overrides: Record<string, unknown> = {}) {
	return {
		notice: n.id,
		about: n.subject,
		kind: `"${n.kind}"`,
		date: `"${n.date}"`,
		evidence: n.evidenceUrl,
		issuerKind: `"${n.issuer.kind}"`,
		issuerId: `"${n.issuer.id}"`,
		issuerName: JSON.stringify(n.issuer.name),
		reason: JSON.stringify(n.reason),
		replacement: n.replacement,
		reinstates: JSON.stringify(n.reinstates),
		recordedAt: `"${n.recordedAt}"`,
		...overrides,
	};
}

test('round trip: query rows back into identical notices', () => {
	for (const shape of [
		{ bindings: [rowFor(notice)] },
		{ results: { bindings: [rowFor(notice)] } },
		{ result: { bindings: [rowFor(notice), rowFor(notice)] } },
	]) {
		const { notices, rejected } = bindingsToNotices(shape);
		assert.equal(rejected, 0);
		assert.deepEqual(notices, [notice]);
	}
});

test('rows whose content does not match their id are dropped', () => {
	const tampered = rowFor(notice, { kind: '"retraction"' });
	const bad = rowFor(notice, { date: '"yesterday"' });
	const noIssuer = rowFor(notice, { issuerId: undefined });
	const { notices, rejected } = bindingsToNotices({ bindings: [tampered, bad, noIssuer] });
	assert.equal(notices.length, 0);
	assert.equal(rejected, 3);
});
