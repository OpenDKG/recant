import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { LocalRegister } from '../src/register.js';
import { LocalSyncStore, runSync } from '../src/sync.js';

const pubmedXml = `<?xml version="1.0"?>
<PubmedArticleSet>
  <PubmedArticle>
    <MedlineCitation>
      <PMID Version="1">100</PMID>
      <Article>
        <ArticleTitle>Retraction notice</ArticleTitle>
        <ArticleIdList><ArticleId IdType="doi">10.5555/notice.sync</ArticleId></ArticleIdList>
        <PubDate><Year>2024</Year><Month>Jan</Month><Day>15</Day></PubDate>
        <PublicationTypeList><PublicationType>Retraction Notice</PublicationType></PublicationTypeList>
      </Article>
      <CommentsCorrectionsList>
        <CommentsCorrections RefType="RetractionOf"><PMID Version="1">200</PMID></CommentsCorrections>
      </CommentsCorrectionsList>
    </MedlineCitation>
  </PubmedArticle>
  <PubmedArticle>
    <MedlineCitation>
      <PMID Version="1">200</PMID>
      <Article>
        <ArticleTitle>Retracted paper</ArticleTitle>
        <ArticleIdList><ArticleId IdType="doi">10.5555/paper.sync</ArticleId></ArticleIdList>
        <PubDate><Year>2020</Year><Month>Feb</Month><Day>1</Day></PubDate>
        <PublicationTypeList><PublicationType>Retracted Publication</PublicationType></PublicationTypeList>
      </Article>
      <CommentsCorrectionsList>
        <CommentsCorrections RefType="RetractionIn"><PMID Version="1">100</PMID></CommentsCorrections>
      </CommentsCorrectionsList>
    </MedlineCitation>
  </PubmedArticle>
</PubmedArticleSet>`;

const retractedOnlyXml = `<?xml version="1.0"?>
<PubmedArticleSet>
  <PubmedArticle>
    <MedlineCitation>
      <PMID Version="1">300</PMID>
      <Article>
        <ArticleTitle>Retracted without its notice in this batch</ArticleTitle>
        <PubDate><Year>2020</Year><Month>Feb</Month><Day>1</Day></PubDate>
        <PublicationTypeList><PublicationType>Retracted Publication</PublicationType></PublicationTypeList>
      </Article>
      <CommentsCorrectionsList>
        <CommentsCorrections RefType="RetractionIn"><PMID Version="1">999</PMID></CommentsCorrections>
      </CommentsCorrectionsList>
    </MedlineCitation>
  </PubmedArticle>
</PubmedArticleSet>`;

function pubmedFetch(xml: string, ids: string[], calls: string[]): typeof fetch {
	return (async (url: string | URL) => {
		const value = String(url);
		calls.push(value);
		if (value.includes('esearch.fcgi')) {
			return new Response(JSON.stringify({ esearchresult: { idlist: ids } }), { status: 200 });
		}
		return new Response(xml, { status: 200 });
	}) as typeof fetch;
}

test('PubMed sync records a cursor, a run, notices, aliases and no quarantine', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'recant-sync-run-'));
	try {
		const register = new LocalRegister(join(dir, 'notices.jsonl'));
		const store = new LocalSyncStore(join(dir, 'sync'));
		const calls: string[] = [];
		const now = () => new Date('2024-06-01T12:00:00.000Z');
		const fetchImpl = pubmedFetch(pubmedXml, ['100', '200'], calls);

		const first = await runSync({ source: 'pubmed', register, syncStore: store, fetchImpl, now, recordedBy: 'test' });
		assert.equal(first.notices, 1);
		assert.equal(first.recorded, 1);
		assert.equal(first.aliases, 1);
		assert.equal(first.aliasesStored, 1);
		assert.equal(first.quarantined, 0);
		assert.equal(first.cursorBefore, undefined);
		assert.equal(first.cursorAfter, '2024-06-01');
		assert.equal(first.cursorAdvanced, true);
		assert.doesNotMatch(calls[0]!, /datetype=edat/);
		assert.equal((await store.getCursor('pubmed'))?.cursor, '2024-06-01');

		calls.length = 0;
		const second = await runSync({ source: 'pubmed', register, syncStore: store, fetchImpl, now, recordedBy: 'test' });
		assert.equal(second.since, '2024-06-01');
		assert.equal(second.recorded, 0);
		assert.equal(second.duplicates, 1);
		assert.equal(second.cursorAdvanced, false);
		assert.match(calls[0]!, /datetype=edat&mindate=2024\/06\/01&maxdate=/);

		const limited = await runSync({
			source: 'pubmed',
			register,
			syncStore: store,
			fetchImpl,
			now,
			limit: 1,
		});
		assert.equal(limited.cursorAdvanced, false);
		assert.equal(limited.cursorAfter, '2024-06-01');
		const runs = (await store.load()).runs;
		assert.equal(runs.length, 3);
		assert.equal(runs[2]!.limit, 1);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('PubMed sync quarantines a retracted record with no notice in the batch', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'recant-sync-run-'));
	try {
		const register = new LocalRegister(join(dir, 'notices.jsonl'));
		const store = new LocalSyncStore(join(dir, 'sync'));
		const calls: string[] = [];
		const report = await runSync({
			source: 'pubmed',
			register,
			syncStore: store,
			fetchImpl: pubmedFetch(retractedOnlyXml, ['300'], calls),
			now: () => new Date('2024-06-01T12:00:00.000Z'),
		});
		assert.equal(report.notices, 0);
		assert.equal(report.quarantined, 1);
		assert.match(report.firstQuarantined[0]!.reason, /no Retraction Notice record/);
		const state = await store.load();
		assert.equal(state.quarantine.length, 1);
		assert.equal(state.quarantine[0]!.record, '1');
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('Retraction Watch sync skips an unchanged file and force re-runs it', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'recant-sync-run-'));
	const fixture = fileURLToPath(new URL('../../test/fixtures/retraction-watch-sample.csv', import.meta.url));
	try {
		const register = new LocalRegister(join(dir, 'notices.jsonl'));
		const store = new LocalSyncStore(join(dir, 'sync'));
		const now = () => new Date('2024-06-01T12:00:00.000Z');

		const first = await runSync({ source: 'retraction-watch', file: fixture, register, syncStore: store, now });
		assert.equal(first.notices, 3);
		assert.equal(first.recorded, 3);
		assert.equal(first.cursorAdvanced, true);

		const second = await runSync({ source: 'retraction-watch', file: fixture, register, syncStore: store, now });
		assert.equal(second.skipped, 'file unchanged');
		assert.equal(second.notices, 0);

		const forced = await runSync({
			source: 'retraction-watch',
			file: fixture,
			register,
			syncStore: store,
			now,
			force: true,
		});
		assert.equal(forced.notices, 3);
		assert.equal(forced.duplicates, 3);
		assert.equal(forced.recorded, 0);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('sync rejects an unknown source, a bad since and a missing RW file', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'recant-sync-run-'));
	try {
		const register = new LocalRegister(join(dir, 'notices.jsonl'));
		const store = new LocalSyncStore(join(dir, 'sync'));
		await assert.rejects(
			runSync({ source: 'unknown', register, syncStore: store }),
			/unknown sync source/,
		);
		await assert.rejects(
			runSync({ source: 'pubmed', register, syncStore: store, since: '01/06/2024' }),
			/since must be YYYY-MM-DD/,
		);
		await assert.rejects(
			runSync({ source: 'retraction-watch', register, syncStore: store }),
			/needs --file/,
		);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
