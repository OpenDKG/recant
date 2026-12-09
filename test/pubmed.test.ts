import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	importPubmed,
	parsePubmedXml,
	pubmedArticlesToReport,
} from '../src/importers/pubmed.js';

const xml = `<?xml version="1.0"?>
<PubmedArticleSet>
  <PubmedArticle>
    <MedlineCitation>
      <PMID Version="1">100</PMID>
      <Article>
        <ArticleTitle>Retraction notice for a paper</ArticleTitle>
        <ArticleIdList><ArticleId IdType="doi">10.5555/notice.1</ArticleId></ArticleIdList>
        <PubDate><Year>2024</Year><Month>Jan</Month><Day>15</Day></PubDate>
        <PublicationTypeList><PublicationType>Retraction Notice</PublicationType></PublicationTypeList>
      </Article>
      <CommentsCorrectionsList>
        <CommentsCorrections RefType="RetractionOf">
          <RefSource>Example Journal</RefSource>
          <PMID Version="1">200</PMID>
        </CommentsCorrections>
      </CommentsCorrectionsList>
    </MedlineCitation>
  </PubmedArticle>
  <PubmedArticle>
    <MedlineCitation>
      <PMID Version="1">200</PMID>
      <Article>
        <ArticleTitle>Retracted paper</ArticleTitle>
        <ArticleIdList><ArticleId IdType="doi">10.5555/paper.1</ArticleId></ArticleIdList>
        <PubDate><Year>2020</Year><Month>Feb</Month><Day>1</Day></PubDate>
        <PublicationTypeList><PublicationType>Retracted Publication</PublicationType></PublicationTypeList>
      </Article>
      <CommentsCorrectionsList>
        <CommentsCorrections RefType="RetractionIn">
          <PMID Version="1">100</PMID>
        </CommentsCorrections>
      </CommentsCorrectionsList>
    </MedlineCitation>
  </PubmedArticle>
</PubmedArticleSet>`;

test('PubMed XML becomes one notice and a PMID-DOI same-work alias', () => {
	const articles = parsePubmedXml(xml);
	assert.equal(articles.length, 2);
	assert.equal(articles[0]!.pmid, '100');
	assert.equal(articles[0]!.doi, '10.5555/notice.1');
	assert.equal(articles[0]!.date, '2024-01-15');
	assert.deepEqual(articles[0]!.retractionOf, ['200']);
	assert.deepEqual(articles[1]!.retractionIn, ['100']);

	const report = pubmedArticlesToReport(articles, { recordedBy: 'test' });
	assert.equal(report.skipped.length, 0);
	assert.equal(report.notices.length, 1);
	const notice = report.notices[0]!;
	assert.equal(notice.subject, 'https://pubmed.ncbi.nlm.nih.gov/200/');
	assert.equal(notice.evidenceUrl, 'https://pubmed.ncbi.nlm.nih.gov/100/');
	assert.equal(notice.noticeDoi, '10.5555/notice.1');
	assert.equal(notice.date, '2024-01-15');
	assert.equal(notice.issuer.id, 'importer:pubmed');
	assert.equal(notice.importSource, 'pubmed');
	assert.deepEqual(report.aliases, [
		{
			from: 'https://pubmed.ncbi.nlm.nih.gov/200/',
			to: 'https://doi.org/10.5555/paper.1',
			kind: 'same-work',
			source: 'pubmed',
		},
	]);
});

test('a Retracted Publication without its notice in the batch is skipped, not dated wrongly', () => {
	const articles = parsePubmedXml(xml);
	const report = pubmedArticlesToReport([articles[1]!]);
	assert.equal(report.notices.length, 0);
	assert.equal(report.aliases.length, 0);
	assert.match(report.skipped[0]!.reason, /no Retraction Notice record/);
});

test('importPubmed queries esearch then efetch with the selected limit', async () => {
	const calls: string[] = [];
	const fetchImpl = (async (url: string | URL) => {
		const value = String(url);
		calls.push(value);
		if (value.includes('esearch.fcgi')) {
			return new Response(JSON.stringify({ esearchresult: { idlist: ['100', '200'] } }), { status: 200 });
		}
		if (value.includes('efetch.fcgi')) return new Response(xml, { status: 200 });
		return new Response('not found', { status: 404 });
	}) as typeof fetch;

	const report = await importPubmed({ fetchImpl, limit: 2, query: 'retraction', recordedBy: 'test' });
	assert.equal(report.notices.length, 1);
	assert.match(calls[0]!, /esearch\.fcgi\?db=pubmed&term=retraction&retmode=json&retmax=2/);
	assert.match(calls[1]!, /efetch\.fcgi\?db=pubmed&id=100,200&retmode=xml/);
});

test('a failed PubMed request rejects with the HTTP status', async () => {
	const fetchImpl = (async () => new Response('down', { status: 503 })) as typeof fetch;
	await assert.rejects(importPubmed({ fetchImpl }), /PubMed esearch failed: HTTP 503/);
});

test('PubMed since adds an Entrez date window', async () => {
	const calls: string[] = [];
	const fetchImpl = (async (url: string | URL) => {
		calls.push(String(url));
		return new Response(JSON.stringify({ esearchresult: { idlist: [] } }), { status: 200 });
	}) as typeof fetch;
	await importPubmed({ fetchImpl, since: '2024-01-01', limit: 1 });
	assert.match(calls[0]!, /datetype=edat&mindate=2024\/01\/01&maxdate=/);
});
