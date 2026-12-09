import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	europePmcToReport,
	fetchEuropePmcRecords,
	importEuropePmc,
	parseEuropePmcResults,
} from '../src/importers/europepmc.js';

const json = {
	resultList: {
		result: [
			{
				pmid: '200',
				doi: '10.5555/paper.1',
				pmcid: 'PMC1',
				title: 'Retracted paper',
				firstPublicationDate: '2020-02-01',
				commentCorrectionList: {
					commentCorrection: [{ id: '100', source: 'MED', type: 'Retraction in' }],
				},
			},
			{
				doi: '10.5555/paper.2',
				firstPublicationDate: '2021-01-01',
				commentCorrectionList: {
					commentCorrection: [{ id: '101', source: 'MED', type: 'Retraction in' }],
				},
			},
		],
	},
};

test('Europe PMC records become same-work aliases and count retraction links', () => {
	const records = parseEuropePmcResults(json);
	assert.equal(records.length, 2);
	assert.equal(records[0]!.retracted, true);
	assert.equal(records[0]!.date, '2020-02-01');

	const report = europePmcToReport(records);
	assert.equal(report.retracted, 2);
	assert.equal(report.notices.length, 0);
	assert.equal(report.aliases.length, 1);
	assert.deepEqual(report.aliases[0], {
		from: 'https://pubmed.ncbi.nlm.nih.gov/200/',
		to: 'https://doi.org/10.5555/paper.1',
		kind: 'same-work',
		source: 'europepmc',
	});
	assert.equal(report.skipped.length, 1);
	assert.match(report.skipped[0]!.reason, /PMID and DOI/);
});

test('Europe PMC fetch uses the search API and page size', async () => {
	const calls: string[] = [];
	const fetchImpl = (async (url: string | URL) => {
		calls.push(String(url));
		return new Response(JSON.stringify(json), { status: 200 });
	}) as typeof fetch;

	const records = await fetchEuropePmcRecords({ fetchImpl, limit: 2, query: 'RETRACTED:y' });
	assert.equal(records.length, 2);
	assert.match(calls[0]!, /\/search\?query=RETRACTED%3Ay&format=json&resultType=core&pageSize=2/);
});

test('a failed Europe PMC request rejects with the HTTP status', async () => {
	const fetchImpl = (async () => new Response('down', { status: 502 })) as typeof fetch;
	await assert.rejects(importEuropePmc({ fetchImpl }), /Europe PMC search failed: HTTP 502/);
});
