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

test('a Europe PMC Retraction of record becomes a dated notice and an alias', () => {
	const noticeJson = {
		resultList: {
			result: [
				{
					pmid: '500',
					doi: '10.5555/notice.5',
					firstPublicationDate: '2024-05-01',
					commentCorrectionList: {
						commentCorrection: [{ id: '501', source: 'MED', type: 'Retraction of' }],
					},
				},
			],
		},
	};
	const report = europePmcToReport(parseEuropePmcResults(noticeJson));
	assert.equal(report.retracted, 1);
	assert.equal(report.notices.length, 1);
	const notice = report.notices[0]!;
	assert.equal(notice.subject, 'https://pubmed.ncbi.nlm.nih.gov/501/');
	assert.equal(notice.evidenceUrl, 'https://pubmed.ncbi.nlm.nih.gov/500/');
	assert.equal(notice.noticeDoi, '10.5555/notice.5');
	assert.equal(notice.date, '2024-05-01');
	assert.equal(notice.issuer.id, 'importer:europepmc');
	assert.equal(report.aliases.length, 1);
});

test('Europe PMC defaults to the live Retraction Notice publication type', async () => {
	const calls: string[] = [];
	const fetchImpl = (async (url: string | URL) => {
		calls.push(String(url));
		return new Response(JSON.stringify({ resultList: { result: [] } }), { status: 200 });
	}) as typeof fetch;
	await fetchEuropePmcRecords({ fetchImpl, limit: 1 });
	assert.match(calls[0]!, /query=PUB_TYPE%3A%22Retraction%20Notice%22/);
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

test('Europe PMC since adds a FIRST_PDATE lower bound', async () => {
	const calls: string[] = [];
	const fetchImpl = (async (url: string | URL) => {
		calls.push(String(url));
		return new Response(JSON.stringify({ resultList: { result: [] } }), { status: 200 });
	}) as typeof fetch;
	await fetchEuropePmcRecords({ fetchImpl, since: '2024-01-01', limit: 1 });
	assert.match(calls[0]!, /FIRST_PDATE%3A%5B2024-01-01%20TO%203000-12-31%5D/);
});
