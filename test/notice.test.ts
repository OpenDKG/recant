import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNotice, NoticeValidationError } from '../src/notice.js';

const ok = {
	subject: 'https://doi.org/10.5555/ABC',
	kind: 'Retraction',
	date: '2024-01-10',
	evidenceUrl: '10.5555/retraction.1',
	issuerKind: 'publisher',
};

test('same notice recorded by different people gets the same id', () => {
	const a = createNotice({ ...ok, recordedBy: 'alice', recordedAt: '2024-01-01T00:00:00Z' });
	const b = createNotice({ ...ok, subject: 'doi:10.5555/abc', recordedBy: 'bob', recordedAt: '2025-01-01T00:00:00Z' });
	assert.equal(a.id, b.id);
	assert.match(a.id, /^urn:recant:notice:[0-9a-f]{32}$/);
	assert.equal(a.evidenceUrl, 'https://doi.org/10.5555/retraction.1');
	assert.equal(a.kind, 'retraction');
});

test('validation errors are specific', () => {
	assert.throws(() => createNotice({ ...ok, kind: 'deleted' }), /kind must be one of/);
	assert.throws(() => createNotice({ ...ok, date: '10/01/2024' }), /YYYY-MM-DD/);
	assert.throws(() => createNotice({ ...ok, subject: 'not an id' }), NoticeValidationError);
	assert.throws(() => createNotice({ ...ok, evidenceUrl: 'trust me' }), /evidenceUrl/);
	assert.throws(() => createNotice({ ...ok, kind: 'fact-check' }), /need a rating/);
	assert.throws(() => createNotice({ ...ok, rating: 'false' }), /only applies to fact-check/);
});

test('free text is cleaned and capped', () => {
	const n = createNotice({ ...ok, reason: `  line one\n\tline two ${'x'.repeat(600)}` });
	assert.ok(n.reason!.startsWith('line one line two'));
	assert.ok(n.reason!.length <= 500);
});
