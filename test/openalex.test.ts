import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	fetchOpenAlexWorks,
	importOpenAlex,
	openAlexToReport,
	parseOpenAlexWorks,
} from '../src/importers/openalex.js';

const json = {
	results: [
		{
			doi: 'https://doi.org/10.5555/paper.1',
			ids: { pmid: 'https://pubmed.ncbi.nlm.nih.gov/200/' },
			title: 'Pulled paper',
			publication_date: '2020-02-01',
			is_retracted: true,
		},
		{
			doi: 'https://doi.org/10.5555/paper.2',
			title: 'Clean paper',
			publication_date: '2021-01-01',
			is_retracted: false,
		},
	],
};

test('OpenAlex works become same-work aliases and a pulled count', () => {
	const works = parseOpenAlexWorks(json);
	assert.equal(works.length, 2);
	const report = openAlexToReport(works);
	assert.equal(report.pulled, 1);
	assert.equal(report.notices.length, 0);
	assert.equal(report.aliases.length, 1);
	assert.deepEqual(report.aliases[0], {
		from: 'https://doi.org/10.5555/paper.1',
		to: 'https://pubmed.ncbi.nlm.nih.gov/200/',
		kind: 'same-work',
		source: 'openalex',
	});
	assert.equal(report.skipped.length, 1);
	assert.match(report.skipped[0]!.reason, /DOI and PMID/);
});

test('OpenAlex fetch always sends include_pulled and the key when supplied', async () => {
	const calls: string[] = [];
	const fetchImpl = (async (url: string | URL) => {
		calls.push(String(url));
		return new Response(JSON.stringify(json), { status: 200 });
	}) as typeof fetch;
	const works = await fetchOpenAlexWorks({ fetchImpl, limit: 2, apiKey: 'test-key' });
	assert.equal(works.length, 2);
	assert.match(
		calls[0]!,
		/\/works\?filter=is_retracted%3Atrue&per-page=2&include_pulled=true&api_key=test-key/,
	);
});

test('a failed OpenAlex request rejects with the HTTP status', async () => {
	const fetchImpl = (async () => new Response('down', { status: 429 })) as typeof fetch;
	await assert.rejects(importOpenAlex({ fetchImpl }), /OpenAlex works request failed: HTTP 429/);
});

test('OpenAlex since adds from_updated_date', async () => {
	const calls: string[] = [];
	const fetchImpl = (async (url: string | URL) => {
		calls.push(String(url));
		return new Response(JSON.stringify({ results: [] }), { status: 200 });
	}) as typeof fetch;
	await fetchOpenAlexWorks({ fetchImpl, since: '2024-01-01', limit: 1 });
	assert.match(calls[0]!, /filter=is_retracted%3Atrue%2Cfrom_updated_date%3A2024-01-01/);
});
