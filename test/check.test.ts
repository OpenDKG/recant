import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatCheck, type CheckResult } from '../src/check.js';

const result: CheckResult = {
	checked: 2,
	unrecognised: [],
	results: [
		{
			subject: 'https://doi.org/10.5555/hist',
			verdict: 'no-active-notice',
			summary: 'Earlier notices exist but none is currently in effect.',
			notices: [],
			corroboration: { observations: 0, independent: 0, issuers: [] },
			trace: { considered: [] },
			coverage: { sources: ['local'], entityType: 'paper', venueInCoverage: true, outOfScope: false },
			input: { scheme: 'doi', value: '10.5555/hist', iri: 'https://doi.org/10.5555/hist' },
		},
		{
			subject: 'https://doi.org/10.5555/none',
			verdict: 'not-in-register',
			summary: 'No notices recorded for this source. That is not the same as verified.',
			notices: [],
			corroboration: { observations: 0, independent: 0, issuers: [] },
			trace: { considered: [] },
			coverage: { sources: ['local'], entityType: 'paper', venueInCoverage: true, outOfScope: false },
			input: { scheme: 'doi', value: '10.5555/none', iri: 'https://doi.org/10.5555/none' },
		},
	],
};

test('verdict labels never say OK or imply verification', () => {
	const text = formatCheck(result);
	assert.match(text, /NO ACTIVE NOTICE — history exists/);
	assert.match(text, /NO NOTICES — not verified/);
	assert.doesNotMatch(text, /\bOK\b/);
	assert.doesNotMatch(text, /\[no notices\]/);
});

test('coverage lines appear only when they change the meaning', () => {
	const uncovered: CheckResult = {
		checked: 1,
		unrecognised: [],
		results: [
			{
				subject: 'https://example.com/blog',
				verdict: 'not-in-register',
				summary: 'No notices recorded for this source. That is not the same as verified.',
				notices: [],
				corroboration: { observations: 0, independent: 0, issuers: [] },
				trace: { considered: [] },
				coverage: { sources: ['local'], entityType: 'other', venueInCoverage: false, outOfScope: false },
				input: { scheme: 'url', value: 'https://example.com/blog', iri: 'https://example.com/blog' },
			},
		],
	};
	assert.match(formatCheck(uncovered), /coverage: source type not covered \(papers only\)/);
});
