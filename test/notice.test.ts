import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNotice, eventKey, NoticeValidationError } from '../src/notice.js';

const ok = {
	subject: 'https://doi.org/10.5555/ABC',
	kind: 'Retraction',
	date: '2024-01-10',
	evidenceUrl: '10.5555/retraction.1',
	issuerKind: 'publisher',
	issuerId: 'issuer:example-press',
};

test('the same observation from the same issuer gets one id; a different issuer is a separate observation', () => {
	const a = createNotice({ ...ok, recordedBy: 'alice', recordedAt: '2024-01-01T00:00:00Z' });
	const b = createNotice({ ...ok, subject: 'doi:10.5555/abc', recordedBy: 'bob', recordedAt: '2025-01-01T00:00:00Z' });
	const other = createNotice({ ...ok, issuerId: 'importer:retraction-watch' });
	assert.equal(a.id, b.id);
	assert.notEqual(a.id, other.id);
	assert.match(a.id, /^urn:recant:notice:[0-9a-f]{32}$/);
	assert.equal(a.evidenceUrl, 'https://doi.org/10.5555/retraction.1');
	assert.equal(a.kind, 'retraction');
	assert.equal(a.issuer.id, 'issuer:example-press');
	assert.equal(a.noticeDoi, '10.5555/retraction.1');
});

test('the event key uses the notice DOI, not the evidence URL, and falls back to the date', () => {
	const pubmed = createNotice({
		...ok,
		evidenceUrl: 'https://pubmed.ncbi.nlm.nih.gov/999/',
		noticeDoi: '10.5555/retraction.1',
		issuerId: 'importer:retraction-watch',
	});
	const doi = createNotice({
		...ok,
		evidenceUrl: 'https://doi.org/10.5555/retraction.1',
		issuerId: 'importer:crossref',
	});
	assert.equal(eventKey(pubmed), eventKey(doi));
	const noDoi = createNotice({ ...ok, evidenceUrl: 'https://example.com/notice', noticeDoi: undefined });
	const otherDate = createNotice({ ...ok, date: '2024-01-11', evidenceUrl: 'https://example.com/notice', noticeDoi: undefined });
	assert.notEqual(eventKey(noDoi), eventKey(otherDate));
});

test('issuerId is required and validated', () => {
	const { issuerId: _, ...withoutId } = ok;
	assert.throws(() => createNotice(withoutId as typeof ok), /issuerId/);
	assert.throws(() => createNotice({ ...ok, issuerId: 'has spaces' }), /issuerId/);
	assert.throws(() => createNotice({ ...ok, noticeDoi: 'not-a-doi' }), /noticeDoi/);
});

test('validation errors are specific', () => {
	assert.throws(() => createNotice({ ...ok, kind: 'deleted' }), /kind must be one of/);
	assert.throws(() => createNotice({ ...ok, date: '10/01/2024' }), /YYYY-MM-DD/);
	assert.throws(() => createNotice({ ...ok, subject: 'not an id' }), NoticeValidationError);
	assert.throws(() => createNotice({ ...ok, evidenceUrl: 'trust me' }), /evidenceUrl/);
	assert.throws(() => createNotice({ ...ok, kind: 'fact-check' }), /need a rating/);
	assert.throws(() => createNotice({ ...ok, rating: 'false' }), /only applies to fact-check/);
	assert.throws(
		() => createNotice({ ...ok, kind: 'reinstatement', reinstates: ['not-a-notice-id'] }),
		/notice ids/,
	);
});

test('free text is cleaned and capped', () => {
	const n = createNotice({ ...ok, reason: `  line one\n\tline two ${'x'.repeat(600)}` });
	assert.ok(n.reason!.startsWith('line one line two'));
	assert.ok(n.reason!.length <= 500);
});
