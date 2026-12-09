import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

const pubmedXml = `<?xml version="1.0"?>
<PubmedArticleSet>
  <PubmedArticle>
    <MedlineCitation>
      <PMID Version="1">100</PMID>
      <Article>
        <ArticleTitle>Retraction notice</ArticleTitle>
        <ArticleIdList><ArticleId IdType="doi">10.5555/notice.1</ArticleId></ArticleIdList>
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
        <ArticleIdList><ArticleId IdType="doi">10.5555/paper.1</ArticleId></ArticleIdList>
        <PubDate><Year>2020</Year><Month>Feb</Month><Day>1</Day></PubDate>
        <PublicationTypeList><PublicationType>Retracted Publication</PublicationType></PublicationTypeList>
      </Article>
      <CommentsCorrectionsList>
        <CommentsCorrections RefType="RetractionIn"><PMID Version="1">100</PMID></CommentsCorrections>
      </CommentsCorrectionsList>
    </MedlineCitation>
  </PubmedArticle>
</PubmedArticleSet>`;

const europePmcJson = JSON.stringify({
	resultList: {
		result: [
			{
				pmid: '300',
				doi: '10.5555/paper.3',
				firstPublicationDate: '2023-01-01',
				commentCorrectionList: {
					commentCorrection: [{ id: '301', source: 'MED', type: 'Retraction in' }],
				},
			},
		],
	},
});

test('CLI imports PubMed and Europe PMC fixtures, records aliases, then checks by DOI', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'recant-import-'));
	try {
		const pubmedFile = join(dir, 'pubmed.xml');
		const europePmcFile = join(dir, 'europepmc.json');
		await writeFile(pubmedFile, pubmedXml, 'utf8');
		await writeFile(europePmcFile, europePmcJson, 'utf8');
		const env = {
			...process.env,
			RECANT_STORE: join(dir, 'notices.jsonl'),
			RECANT_TRUST: join(dir, 'trust.json'),
			RECANT_IDENTITY: join(dir, 'identity.json'),
		};
		const run = (args: string[]) => spawnSync(process.execPath, [cli, ...args], { env, encoding: 'utf8' });

		const pubmed = run(['import', 'pubmed', '--fixture', pubmedFile]);
		assert.equal(pubmed.status, 0, pubmed.stderr);
		const pubmedReport = JSON.parse(pubmed.stdout) as {
			source: string;
			parsed: number;
			recorded: number;
			aliases: number;
			aliasesStored: number;
			skipped: number;
		};
		assert.deepEqual(
			{
				source: pubmedReport.source,
				parsed: pubmedReport.parsed,
				recorded: pubmedReport.recorded,
				aliases: pubmedReport.aliases,
				aliasesStored: pubmedReport.aliasesStored,
				skipped: pubmedReport.skipped,
			},
			{ source: 'pubmed', parsed: 1, recorded: 1, aliases: 1, aliasesStored: 1, skipped: 0 },
		);

		const europePmc = run(['import', 'europepmc', '--fixture', europePmcFile]);
		assert.equal(europePmc.status, 0, europePmc.stderr);
		const europePmcReport = JSON.parse(europePmc.stdout) as {
			source: string;
			parsed: number;
			aliases: number;
			aliasesStored: number;
		};
		assert.equal(europePmcReport.source, 'europepmc');
		assert.equal(europePmcReport.parsed, 0);
		assert.equal(europePmcReport.aliases, 1);
		assert.equal(europePmcReport.aliasesStored, 1);

		const trust = run(['trust', 'add', 'importer:pubmed', '--tier', 'tier-1', '--scope', 'global']);
		assert.equal(trust.status, 0, trust.stderr);

		const check = run(['check', '--json', '10.5555/paper.1']);
		assert.equal(check.status, 1, check.stderr);
		const result = JSON.parse(check.stdout) as {
			results: Array<{ verdict: string; matchedViaAlias?: { iri: string; kind: string } }>;
		};
		assert.equal(result.results[0]!.verdict, 'do-not-cite');
		assert.deepEqual(result.results[0]!.matchedViaAlias, {
			iri: 'https://pubmed.ncbi.nlm.nih.gov/200/',
			kind: 'same-work',
		});
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
