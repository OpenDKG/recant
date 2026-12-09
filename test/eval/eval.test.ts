import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTrustRegistry } from '../../src/trust.js';
import { parseEvalCases } from './cases.js';
import { evalToCsv, formatEval, runEval } from './runner.js';
import { syntheticCases } from './synthetic.js';

const trust = createTrustRegistry([
	{ issuerId: 'issuer:press', tier: 'tier-1', scopes: ['global'], name: 'Example Press' },
	{ issuerId: 'issuer:press-b', tier: 'tier-1', scopes: ['global'], name: 'Another Press' },
	{ issuerId: 'issuer:journal', tier: 'tier-2', scopes: ['global'], name: 'Example Journal' },
	{ issuerId: 'issuer:factcheck', tier: 'tier-2', scopes: ['global'], name: 'Example Check' },
]);

test('the synthetic gold set passes the harness at full precision and recall', () => {
	const cases = parseEvalCases(syntheticCases);
	const report = runEval(cases, { trust });
	assert.equal(report.total, syntheticCases.length);
	assert.equal(report.mismatches.length, 0, formatEval(report));
	assert.equal(report.precision, 1);
	assert.equal(report.recall, 1);
	assert.equal(report.falsePositiveRate, 0);

	const disputed = report.results.find((result) => result.id === 'disputed');
	assert.equal(disputed?.disputed, true);
	assert.equal(disputed?.actual, 'caution');
	const alias = report.results.find((result) => result.id === 'alias');
	assert.equal(alias?.matchedViaAlias, true);
	assert.equal(alias?.actual, 'do-not-cite');

	const csv = evalToCsv(report);
	assert.match(csv, /^id,expected,actual,correct,disputed,matchedViaAlias,tags/m);
	assert.match(csv, /alias,do-not-cite,do-not-cite,true/);
});

test('parseEvalCases rejects a case with an invalid expected verdict', () => {
	assert.throws(
		() => parseEvalCases([{ id: 'bad', query: 'q', expected: 'ok', notices: [] }]),
		/invalid expected verdict/,
	);
});
