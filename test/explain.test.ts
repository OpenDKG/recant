import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatExplain } from '../src/explain.js';
import { createNotice, type NoticeInput } from '../src/notice.js';
import { createTrustRegistry } from '../src/trust.js';
import type { Alias } from '../src/types.js';
import { computeVerdict } from '../src/verdict.js';

const SUBJECT = 'https://doi.org/10.5555/abc.123';
const trust = createTrustRegistry([
	{ issuerId: 'issuer:example-press', tier: 'tier-1', scopes: ['global'], name: 'Example Press' },
]);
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
const input = { scheme: 'doi' as const, value: '10.5555/abc.123', iri: SUBJECT };

test('a cleared retraction names the reinstatement that cleared it', () => {
	const retraction = n({});
	const reinstatement = n({
		kind: 'reinstatement',
		date: '2024-06-01',
		evidenceUrl: 'https://example.com/reinstated',
	});
	const v = computeVerdict(SUBJECT, [reinstatement, retraction], { trust });
	assert.equal(v.verdict, 'no-active-notice');
	assert.deepEqual(
		v.trace.considered.map((e) => e.kind),
		['retraction', 'reinstatement'],
	);
	const cleared = v.trace.considered[0]!;
	assert.equal(cleared.effect, 'cleared');
	assert.equal(cleared.clearedBy, reinstatement.id);
	assert.deepEqual(cleared.authority, { tier: 'tier-1', registered: true, inScope: true });
	assert.equal(v.trace.active, undefined);
});

test('the scope decision is recorded for an unregistered issuer', () => {
	const v = computeVerdict(SUBJECT, [n({ issuerId: 'issuer:unknown', issuerName: 'Nature' })]);
	assert.equal(v.verdict, 'caution');
	const entry = v.trace.considered[0]!;
	assert.equal(entry.effect, 'active');
	assert.deepEqual(entry.authority, { tier: 'tier-3', registered: false, inScope: false });
	assert.deepEqual(v.trace.active, { noticeId: entry.noticeId, tier: 'tier-3', inScope: false });
});

test('a same-work alias hop is recorded on the trace', () => {
	const pmid = 'https://pubmed.ncbi.nlm.nih.gov/999/';
	const notice = n({});
	const alias: Alias = { from: SUBJECT, to: pmid, kind: 'same-work', source: 'test' };
	const aliases = new Map([
		[SUBJECT, [alias]],
		[pmid, [alias]],
	]);
	const v = computeVerdict(pmid, [notice], { trust, aliases });
	assert.equal(v.verdict, 'do-not-cite');
	assert.deepEqual(v.trace.alias, { from: pmid, to: SUBJECT, kind: 'same-work' });
	assert.equal(v.trace.active?.noticeId, notice.id);
});

test('human output shows the clearing notice and its authority', () => {
	const retraction = n({});
	const reinstatement = n({
		kind: 'reinstatement',
		date: '2024-06-01',
		evidenceUrl: 'https://example.com/reinstated',
	});
	const v = computeVerdict(SUBJECT, [retraction, reinstatement], { trust });
	const text = formatExplain({ ...v, input });
	assert.match(text, /^SOURCE doi:10\.5555\/abc\.123$/m);
	assert.match(text, /^VERDICT NO ACTIVE NOTICE/m);
	assert.match(text, /retraction cleared by reinstatement 2024-06-01/);
	assert.match(text, new RegExp(reinstatement.id));
	assert.match(text, /\[tier-1, registered, in scope\]/);
	assert.match(text, /^ACTIVE AUTHORITY none$/m);
});

test('explain JSON is stable and carries the whole trace', () => {
	const retraction = n({});
	const reinstatement = n({
		kind: 'reinstatement',
		date: '2024-06-01',
		evidenceUrl: 'https://example.com/reinstated',
	});
	const once = JSON.stringify(computeVerdict(SUBJECT, [retraction, reinstatement], { trust }), null, 2);
	const twice = JSON.stringify(computeVerdict(SUBJECT, [retraction, reinstatement], { trust }), null, 2);
	assert.equal(once, twice);

	const parsed = JSON.parse(once);
	assert.deepEqual(Object.keys(parsed).sort(), [
		'corroboration',
		'coverage',
		'notices',
		'subject',
		'summary',
		'trace',
		'verdict',
	]);
	assert.deepEqual(Object.keys(parsed.trace), ['considered']);
	assert.deepEqual(parsed.trace.considered[0], {
		noticeId: retraction.id,
		kind: 'retraction',
		date: '2024-01-10',
		issuerId: 'issuer:example-press',
		effect: 'cleared',
		clearedBy: reinstatement.id,
		authority: { tier: 'tier-1', registered: true, inScope: true },
	});
});

test('not-in-register still carries an empty trace', () => {
	const text = formatExplain({ ...computeVerdict(SUBJECT, [], { trust }), input });
	assert.match(text, /^TRACE no notices considered$/m);
	assert.match(text, /^ACTIVE AUTHORITY none$/m);
});
