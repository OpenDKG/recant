import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	crossrefWorksToReport,
	fetchCrossrefWorks,
	importCrossref,
	kindForUpdateType,
	parseCrossrefWorks,
} from '../src/importers/crossref.js';

const json = {
	message: {
		items: [
			{
				DOI: '10.5555/notice.1',
				title: ['Retraction notice'],
				published: { 'date-parts': [[2024, 1, 15]] },
				'update-to': [{ DOI: '10.5555/paper.1', type: 'retraction' }],
			},
			{
				DOI: '10.5555/notice.2',
				published: { 'date-parts': [[2024, 2, 1]] },
				'update-to': [{ DOI: '10.5555/paper.2', type: 'Correction' }],
			},
		],
	},
};

test('Crossref works become dated notices keyed by the notice DOI', () => {
	const works = parseCrossrefWorks(json);
	assert.equal(works.length, 2);
	const report = crossrefWorksToReport(works, { recordedBy: 'test' });
	assert.equal(report.skipped.length, 0);
	assert.equal(report.notices.length, 2);
	const first = report.notices[0]!;
	assert.equal(first.subject, 'https://doi.org/10.5555/paper.1');
	assert.equal(first.evidenceUrl, 'https://doi.org/10.5555/notice.1');
	assert.equal(first.noticeDoi, '10.5555/notice.1');
	assert.equal(first.date, '2024-01-15');
	assert.equal(first.kind, 'retraction');
	assert.equal(first.issuer.id, 'importer:crossref');
	assert.equal(report.notices[1]!.kind, 'correction');
});

test('dirty update types are normalised, unknown values throw', () => {
	assert.equal(kindForUpdateType('Retraction'), 'retraction');
	assert.equal(kindForUpdateType('expression-of-concern'), 'expression-of-concern');
	assert.equal(kindForUpdateType('partial_retraction'), 'retraction');
	assert.throws(() => kindForUpdateType('retration'), /Unknown Crossref update type/);
	assert.throws(() => kindForUpdateType('68818'), /Unknown Crossref update type/);
});

test('a work with no date is skipped; an unknown type aborts the import', () => {
	const works = parseCrossrefWorks({
		message: {
			items: [
				{ DOI: '10.5555/notice.3', 'update-to': [{ DOI: '10.5555/paper.3', type: 'retraction' }] },
			],
		},
	});
	assert.match(crossrefWorksToReport(works).skipped[0]!.reason, /publication date/);

	assert.throws(
		() =>
			crossrefWorksToReport([
				{
					doi: '10.5555/notice.4',
					date: '2024-04-01',
					updates: [{ doi: '10.5555/paper.4', type: 'retration' }],
				},
			]),
		/Unknown Crossref update type/,
	);
});

test('Crossref fetch uses the update-type filter and requested rows', async () => {
	const calls: string[] = [];
	const fetchImpl = (async (url: string | URL) => {
		calls.push(String(url));
		return new Response(JSON.stringify(json), { status: 200 });
	}) as typeof fetch;
	const works = await fetchCrossrefWorks({ fetchImpl, limit: 2, mailto: 'test@example.com' });
	assert.equal(works.length, 2);
	assert.match(calls[0]!, /\/works\?filter=update-type%3Aretraction&rows=2&mailto=test%40example.com/);
});

test('a failed Crossref request rejects with the HTTP status', async () => {
	const fetchImpl = (async () => new Response('down', { status: 500 })) as typeof fetch;
	await assert.rejects(importCrossref({ fetchImpl }), /Crossref works request failed: HTTP 500/);
});

test('Crossref since adds from-created-date', async () => {
	const calls: string[] = [];
	const fetchImpl = (async (url: string | URL) => {
		calls.push(String(url));
		return new Response(JSON.stringify({ message: { items: [] } }), { status: 200 });
	}) as typeof fetch;
	await fetchCrossrefWorks({ fetchImpl, since: '2024-01-01', limit: 1 });
	assert.match(calls[0]!, /filter=update-type%3Aretraction%2Cfrom-created-date%3A2024-01-01/);
});
