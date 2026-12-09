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
			input: { scheme: 'doi', value: '10.5555/hist', iri: 'https://doi.org/10.5555/hist' },
		},
		{
			subject: 'https://doi.org/10.5555/none',
			verdict: 'not-in-register',
			summary: 'No notices recorded for this source. That is not the same as verified.',
			notices: [],
			corroboration: { observations: 0, independent: 0, issuers: [] },
			trace: { considered: [] },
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
