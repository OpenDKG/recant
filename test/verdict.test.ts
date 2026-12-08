import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNotice, type NoticeInput } from '../src/notice.js';
import { computeVerdict } from '../src/verdict.js';

const SUBJECT = 'https://doi.org/10.5555/abc.123';
const base: NoticeInput = {
	subject: '10.5555/abc.123',
	kind: 'retraction',
	date: '2024-01-10',
	evidenceUrl: 'https://doi.org/10.5555/retraction.1',
	issuerKind: 'publisher',
	issuerId: 'issuer:example-press',
	issuerName: 'Example Press',
	recordedAt: '2024-02-01T00:00:00.000Z',
};
const n = (over: Partial<NoticeInput>) => createNotice({ ...base, ...over });

test('no notices: not-in-register, and never called verified', () => {
	const v = computeVerdict(SUBJECT, []);
	assert.equal(v.verdict, 'not-in-register');
	assert.match(v.summary, /not the same as verified/);
});

test('publisher retraction: do-not-cite with evidence in the summary', () => {
	const v = computeVerdict(SUBJECT, [n({ reason: 'image duplication' })]);
	assert.equal(v.verdict, 'do-not-cite');
	assert.match(v.summary, /Retracted on 2024-01-10 per Example Press \(image duplication\)/);
	assert.match(v.summary, /retraction\.1/);
});

test('community-reported retraction is only caution', () => {
	const v = computeVerdict(SUBJECT, [n({ issuerKind: 'community', issuerName: undefined })]);
	assert.equal(v.verdict, 'caution');
	assert.match(v.summary, /not yet confirmed by the publisher/);
});

test('reinstatement after retraction clears it; order comes from dates, not input order', () => {
	const reinstated = n({ kind: 'reinstatement', date: '2024-06-01', evidenceUrl: 'https://example.com/reinstated' });
	const v = computeVerdict(SUBJECT, [reinstated, n({})]);
	assert.equal(v.verdict, 'no-active-notice');
	assert.deepEqual(v.notices.map((x) => x.kind), ['retraction', 'reinstatement']);
});

test('retraction after a correction still wins', () => {
	const v = computeVerdict(SUBJECT, [
		n({ kind: 'correction', date: '2023-01-01', evidenceUrl: 'https://example.com/corr' }),
		n({ date: '2024-01-10' }),
	]);
	assert.equal(v.verdict, 'do-not-cite');
});

test('correction with replacement points the agent at the corrected version', () => {
	const v = computeVerdict(SUBJECT, [
		n({ kind: 'correction', evidenceUrl: 'https://example.com/corr', replacement: '10.5555/abc.123.v2' }),
	]);
	assert.equal(v.verdict, 'caution');
	assert.equal(v.citeInstead, 'https://doi.org/10.5555/abc.123.v2');
	assert.match(v.summary, /cite the corrected version/);
});

test('fact-check rated false is caution; a later "true" rating supersedes it', () => {
	const falseRating = n({ kind: 'fact-check', rating: 'false', issuerKind: 'fact-checker', issuerName: 'Example Check', evidenceUrl: 'https://example.com/fc1' });
	assert.equal(computeVerdict(SUBJECT, [falseRating]).verdict, 'caution');
	const trueRating = n({ kind: 'fact-check', rating: 'true', issuerKind: 'fact-checker', date: '2025-01-01', evidenceUrl: 'https://example.com/fc2' });
	assert.equal(computeVerdict(SUBJECT, [falseRating, trueRating]).verdict, 'no-active-notice');
});

test('notices about other subjects are ignored', () => {
	const other = n({ subject: '10.5555/other' });
	assert.equal(computeVerdict(SUBJECT, [other]).verdict, 'not-in-register');
});
