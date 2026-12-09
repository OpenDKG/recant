import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseCsv, parseCsvStream } from '../src/importers/csv.js';
import {
	cleanReason,
	importRetractionWatch,
	importRetractionWatchStream,
	toIsoDate,
} from '../src/importers/retraction-watch.js';
import type { Notice } from '../src/types.js';

const fixture = fileURLToPath(new URL('../../test/fixtures/retraction-watch-sample.csv', import.meta.url));

test('CSV: quoted commas, doubled quotes, newlines in quotes, CRLF and BOM', () => {
	const rows = parseCsv('﻿a,b,c\r\n"1,5","say ""hi""","two\nlines"\r\n,,\r\n');
	assert.deepEqual(rows, [{ a: '1,5', b: 'say "hi"', c: 'two\nlines' }]);
});

test('date and reason helpers', () => {
	assert.equal(toIsoDate('3/4/2021 0:00'), '2021-03-04');
	assert.equal(toIsoDate('2021-03-04T00:00:00Z'), '2021-03-04');
	assert.equal(toIsoDate(''), undefined);
	assert.equal(cleanReason('+Duplication of Image;+Fabrication of Data;'), 'Duplication of Image; Fabrication of Data');
	assert.equal(cleanReason('unavailable'), undefined);
});

test('imports the sample and explains every skipped row', async () => {
	const report = importRetractionWatch(await readFile(fixture, 'utf8'), { recordedBy: 'test' });
	assert.deepEqual(
		report.notices.map((n) => [n.subject, n.kind, n.date, n.evidenceUrl]),
		[
			['https://doi.org/10.5555/orig.0001', 'retraction', '2021-03-14', 'https://doi.org/10.5555/retract.0001'],
			['https://doi.org/10.5555/orig.0002', 'expression-of-concern', '2022-07-01', 'https://doi.org/10.5555/eoc.0002'],
			['https://pubmed.ncbi.nlm.nih.gov/12345678/', 'correction', '2023-02-02', 'https://pubmed.ncbi.nlm.nih.gov/34567890/'],
		],
	);
	assert.equal(report.notices[0]?.reason, 'Duplication of Image; Fabrication of Data');
	assert.equal(report.notices[0]?.issuer.kind, 'registry-import');
	assert.equal(report.notices[0]?.importSource, 'retraction-watch');
	assert.deepEqual(
		report.skipped.map((s) => s.record),
		[4, 5],
	);
	assert.match(report.skipped[0]!.reason, /retraction notice/);
	assert.match(report.skipped[1]!.reason, /RetractionDate/);
});

test('a row with no RetractionNature is quarantined, never guessed as a retraction', () => {
	const csv = [
		'Record ID,OriginalPaperDOI,RetractionDate,RetractionNature,RetractionDOI',
		'1,10.5555/orig.0001,3/14/2021,,10.5555/retract.0001',
	].join('\n');
	const report = importRetractionWatch(csv);
	assert.equal(report.notices.length, 0);
	assert.equal(report.skipped.length, 1);
	assert.match(report.skipped[0]!.reason, /RetractionNature/);
});

test('rows with both a DOI and a PMID emit a typed same-work alias', () => {
	const csv = [
		'Record ID,OriginalPaperDOI,OriginalPaperPubMedID,RetractionDate,RetractionNature,RetractionDOI',
		'1,10.5555/orig.0009,999,3/14/2021,Retraction,10.5555/retract.0009',
	].join('\n');
	const report = importRetractionWatch(csv);
	assert.equal(report.notices.length, 1);
	assert.deepEqual(report.aliases, [
		{
			from: 'https://doi.org/10.5555/orig.0009',
			to: 'https://pubmed.ncbi.nlm.nih.gov/999/',
			kind: 'same-work',
			source: 'retraction-watch',
		},
	]);
});

test('CSV stream handles chunks split inside quotes and CRLF pairs', async () => {
	const rows: Record<string, string>[] = [];
	const chunks = ['\uFEFFa,b\r', '\n"1,5","say ""hi""', '\nand bye"\r\n'];
	for await (const row of parseCsvStream(chunks)) rows.push(row);
	assert.deepEqual(rows, [{ a: '1,5', b: 'say "hi"\nand bye' }]);
});

test('URLS is used as evidence when the notice has no DOI or PMID', () => {
	const csv = [
		'Record ID,OriginalPaperDOI,RetractionDate,RetractionNature,RetractionDOI,RetractionPubMedID,URLS',
		'1,10.5555/orig.0010,3/14/2021,Retraction,unavailable,0,https://example.com/notice',
	].join('\n');
	const report = importRetractionWatch(csv);
	assert.equal(report.notices.length, 1);
	assert.equal(report.notices[0]!.evidenceUrl, 'https://example.com/notice');
});

test('the streaming importer yields the same notices as the in-memory one', async () => {
	const csv = await readFile(fixture, 'utf8');
	const sync = importRetractionWatch(csv, { recordedBy: 'test' });
	const streamed: Notice[] = [];
	for await (const event of importRetractionWatchStream(Readable.from([csv.slice(0, 17), csv.slice(17)]), {
		recordedBy: 'test',
	})) {
		if (event.notice) streamed.push(event.notice);
	}
	const strip = ({ recordedAt: _, ...rest }: Notice) => rest;
	assert.deepEqual(streamed.map(strip), sync.notices.map(strip));
});

test('limit stops early', async () => {
	const report = importRetractionWatch(await readFile(fixture, 'utf8'), { limit: 1 });
	assert.equal(report.notices.length, 1);
});
