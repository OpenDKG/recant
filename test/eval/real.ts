import { createReadStream } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseIdentifier } from '../../src/identifiers.js';
import { parseCsvStream } from '../../src/importers/csv.js';
import { importRetractionWatchStream, toIsoDate } from '../../src/importers/retraction-watch.js';
import { createTrustRegistry } from '../../src/trust.js';
import type { Alias, Notice } from '../../src/types.js';
import { parseEvalCases, type EvalCase } from './cases.js';
import { evalToCsv, formatEval, runEval } from './runner.js';
import { syntheticCases } from './synthetic.js';

/**
 * Real gold-set run: 500 Retraction Watch retractions, 500 PubMed controls,
 * 12 synthetic adversarial cases, up to 28 quarantined RW rows and up to 10
 * real DOI-PMID alias cases. The CSV and the generated data stay local; the
 * script writes a report directory and never commits the dataset.
 *
 * Usage:
 *   npm run build
 *   node dist/test/eval/real.js <retraction_watch.csv> [outDir]
 */

const RETRACTION_LIMIT = 500;
const CONTROL_LIMIT = 500;
const QUARANTINE_LIMIT = 28;
const ALIAS_LIMIT = 10;

function present(value: string | undefined): string | undefined {
	if (!value) return undefined;
	const trimmed = value.trim();
	if (!trimmed || /^(unavailable|n\/a|na|none|0)$/i.test(trimmed)) return undefined;
	return trimmed;
}

function pmidIri(pmid: string): string | undefined {
	return parseIdentifier(`PMID ${pmid}`)?.iri;
}

async function collectRetractions(
	csvPath: string,
): Promise<{ notices: Notice[]; aliases: Alias[]; subjects: Set<string>; endpoints: Set<string> }> {
	const notices: Notice[] = [];
	const aliases: Alias[] = [];
	const subjects = new Set<string>();
	const endpoints = new Set<string>();
	const aliasKeys = new Set<string>();
	for await (const event of importRetractionWatchStream(createReadStream(csvPath))) {
		if (event.alias) {
			const key = `${event.alias.from}\n${event.alias.to}`;
			if (!aliasKeys.has(key)) {
				aliasKeys.add(key);
				aliases.push(event.alias);
				endpoints.add(event.alias.from);
				endpoints.add(event.alias.to);
			}
		}
		if (event.notice && event.notice.kind === 'retraction' && !subjects.has(event.notice.subject)) {
			subjects.add(event.notice.subject);
			notices.push(event.notice);
			if (notices.length >= RETRACTION_LIMIT) break;
		}
	}
	return { notices, aliases, subjects, endpoints };
}

async function fetchControls(exclude: Set<string>, count: number): Promise<string[]> {
	const term = '"Journal Article"[pt] NOT "Retracted Publication"[pt] AND 2024:2025[dp]';
	const url =
		'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&term=' +
		encodeURIComponent(term) +
		`&retmode=json&retmax=${Math.max(1000, count)}&sort=pub_date`;
	const response = await fetch(url);
	if (!response.ok) throw new Error(`PubMed control search failed: HTTP ${response.status}`);
	const json = (await response.json()) as { esearchresult?: { idlist?: string[] } };
	const out: string[] = [];
	const seen = new Set<string>();
	for (const pmid of json.esearchresult?.idlist ?? []) {
		const iri = pmidIri(pmid);
		if (!iri || exclude.has(iri) || seen.has(iri)) continue;
		seen.add(iri);
		out.push(iri);
		if (out.length >= count) break;
	}
	return out;
}

async function collectQuarantine(
	csvPath: string,
	exclude: Set<string>,
	count: number,
): Promise<EvalCase[]> {
	const cases: EvalCase[] = [];
	const seen = new Set<string>();
	const knownNatures = new Set(['retraction', 'correction', 'expression of concern', 'reinstatement']);
	for await (const row of parseCsvStream(createReadStream(csvPath))) {
		if (cases.length >= count) break;
		const doi = present(row.OriginalPaperDOI);
		const pmid = present(row.OriginalPaperPubMedID);
		const rawSubject = doi ?? (pmid ? `PMID ${pmid}` : undefined);
		if (!rawSubject) continue;
		const subject = parseIdentifier(rawSubject)?.iri;
		if (!subject || exclude.has(subject) || seen.has(subject)) continue;
		const nature = (row.RetractionNature ?? '').trim().toLowerCase();
		const evidence = present(row.RetractionDOI) ?? present(row.RetractionPubMedID) ?? present(row.URLS);
		const date = toIsoDate(row.RetractionDate);
		if (knownNatures.has(nature) && evidence && date) continue;
		seen.add(subject);
		cases.push({
			id: `quarantine-${cases.length + 1}`,
			query: subject,
			expected: 'not-in-register',
			notices: [],
			aliases: [],
			tags: ['quarantine', 'real'],
		});
	}
	return cases;
}

function aliasCases(notices: Notice[], aliases: Alias[], count: number): EvalCase[] {
	const out: EvalCase[] = [];
	const seen = new Set<string>();
	for (const alias of aliases) {
		if (out.length >= count) break;
		const notice =
			notices.find((candidate) => candidate.subject === alias.from) ??
			notices.find((candidate) => candidate.subject === alias.to);
		if (!notice) continue;
		const query = notice.subject === alias.from ? alias.to : alias.from;
		if (seen.has(query)) continue;
		seen.add(query);
		out.push({
			id: `alias-${out.length + 1}`,
			query,
			expected: 'do-not-cite',
			notices: [notice],
			aliases: [alias],
			tags: ['alias', 'real'],
		});
	}
	return out;
}

async function main(): Promise<void> {
	const csvPath = process.argv[2];
	const outDir = process.argv[3] ?? '.recant/eval';
	if (!csvPath) {
		throw new Error('Usage: node dist/test/eval/real.js <retraction_watch.csv> [outDir]');
	}

	const { notices, aliases, subjects, endpoints } = await collectRetractions(csvPath);
	const exclude = new Set([...subjects, ...endpoints]);
	const controlIris = await fetchControls(exclude, CONTROL_LIMIT);
	const controls: EvalCase[] = controlIris.map((iri, index) => ({
		id: `control-${index + 1}`,
		query: iri,
		expected: 'not-in-register',
		notices: [],
		aliases: [],
		tags: ['control', 'real'],
	}));
	const retractions: EvalCase[] = notices.map((notice, index) => ({
		id: `rw-${index + 1}`,
		query: notice.subject,
		expected: 'do-not-cite',
		notices: [notice],
		aliases: [],
		tags: ['retraction-watch', 'real'],
	}));
	const synthetic = parseEvalCases(syntheticCases);
	const quarantine = await collectQuarantine(csvPath, exclude, QUARANTINE_LIMIT);
	const realAliases = aliasCases(notices, aliases, ALIAS_LIMIT);
	const cases = [...retractions, ...controls, ...synthetic, ...quarantine, ...realAliases];

	const trust = createTrustRegistry([
		{ issuerId: 'importer:retraction-watch', tier: 'tier-1', scopes: ['global'], name: 'Retraction Watch' },
		{ issuerId: 'issuer:press', tier: 'tier-1', scopes: ['global'], name: 'Example Press' },
		{ issuerId: 'issuer:press-b', tier: 'tier-1', scopes: ['global'], name: 'Another Press' },
		{ issuerId: 'issuer:journal', tier: 'tier-2', scopes: ['global'], name: 'Example Journal' },
		{ issuerId: 'issuer:factcheck', tier: 'tier-2', scopes: ['global'], name: 'Example Check' },
	]);
	const report = runEval(cases, { trust });

	await mkdir(outDir, { recursive: true });
	const payload = {
		generatedAt: new Date().toISOString(),
		dataset: {
			retractions: retractions.length,
			controls: controls.length,
			adversarial: synthetic.length + quarantine.length + realAliases.length,
			synthetic: synthetic.length,
			quarantine: quarantine.length,
			aliases: realAliases.length,
		},
		metrics: {
			total: report.total,
			tp: report.tp,
			fp: report.fp,
			fn: report.fn,
			tn: report.tn,
			precision: report.precision,
			recall: report.recall,
			falsePositiveRate: report.falsePositiveRate,
		},
		mismatches: report.mismatches,
	};
	await writeFile(join(outDir, 'report.json'), `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
	await writeFile(join(outDir, 'report.csv'), `${evalToCsv(report)}\n`, 'utf8');
	const caveat =
		'Controls are recent PubMed journal articles not marked "Retracted Publication" and not in the ' +
		'500-notice register; they are a false-positive control set, not a curated clean bibliography. ' +
		'The Retraction Watch CSV and the generated cases stay local.';
	const summary = `${formatEval(report)}\n\n${caveat}\n`;
	await writeFile(join(outDir, 'summary.md'), summary, 'utf8');
	console.log(summary);
}

main().catch((error) => {
	console.error(error instanceof Error ? error.message : error);
	process.exitCode = 1;
});
