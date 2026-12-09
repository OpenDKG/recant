import { parseIdentifier } from '../identifiers.js';
import type { Alias, Notice } from '../types.js';

/**
 * Europe PMC is an alias-enrichment source in Recant: its `commentCorrectionList`
 * exposes retraction links, and its records carry PMID, DOI and PMCID together
 * even for papers with no DOI in Crossref. Recant uses it to join identifiers,
 * while PubMed/Crossref carry the dated notices.
 */

export const EUROPEPMC_IMPORT_SOURCE = 'europepmc';

export interface EuropePmcCommentCorrection {
	id?: string;
	source?: string;
	type?: string;
}

export interface EuropePmcRecord {
	pmid?: string;
	doi?: string;
	pmcid?: string;
	title?: string;
	date?: string;
	retracted: boolean;
	commentCorrections: EuropePmcCommentCorrection[];
}

export interface EuropePmcReport {
	/** Europe PMC is alias-only; notices are emitted by PubMed and Crossref. */
	notices: Notice[];
	aliases: Alias[];
	skipped: { record: number; reason: string }[];
	/** Records that carry a retraction link. */
	retracted: number;
}

export interface EuropePmcOptions {
	fetchImpl?: typeof fetch;
	baseUrl?: string;
	query?: string;
	limit?: number;
}

interface EuropePmcJson {
	resultList?: {
		result?: Array<{
			pmid?: string;
			doi?: string;
			pmcid?: string;
			title?: string;
			firstPublicationDate?: string;
			commentCorrectionList?: {
				commentCorrection?: Array<{ id?: string; source?: string; type?: string }>;
			};
		}>;
	};
}

export function parseEuropePmcResults(json: EuropePmcJson): EuropePmcRecord[] {
	const results = json.resultList?.result ?? [];
	return results.map((raw) => {
		const commentCorrections = (raw.commentCorrectionList?.commentCorrection ?? []).map((entry) => ({
			...(entry.id ? { id: String(entry.id) } : {}),
			...(entry.source ? { source: String(entry.source) } : {}),
			...(entry.type ? { type: String(entry.type) } : {}),
		}));
		return {
			...(raw.pmid ? { pmid: String(raw.pmid) } : {}),
			...(raw.doi ? { doi: String(raw.doi) } : {}),
			...(raw.pmcid ? { pmcid: String(raw.pmcid) } : {}),
			...(raw.title ? { title: String(raw.title) } : {}),
			...(raw.firstPublicationDate ? { date: String(raw.firstPublicationDate).slice(0, 10) } : {}),
			retracted: commentCorrections.some((entry) => /retraction in/i.test(entry.type ?? '')),
			commentCorrections,
		};
	});
}

export function europePmcToReport(records: readonly EuropePmcRecord[]): EuropePmcReport {
	const aliases: Alias[] = [];
	const skipped: EuropePmcReport['skipped'] = [];
	const seen = new Set<string>();
	let retracted = 0;

	records.forEach((record, index) => {
		const recordNumber = index + 1;
		if (record.retracted) retracted++;
		const pmid = record.pmid ? parseIdentifier(`PMID ${record.pmid}`) : undefined;
		const doi = record.doi ? parseIdentifier(record.doi) : undefined;
		if (pmid?.scheme !== 'pmid' || doi?.scheme !== 'doi') {
			skipped.push({
				record: recordNumber,
				reason: 'no usable PMID and DOI pair for a same-work alias',
			});
			return;
		}
		const key = `${pmid.iri}\n${doi.iri}`;
		if (seen.has(key)) return;
		seen.add(key);
		aliases.push({ from: pmid.iri, to: doi.iri, kind: 'same-work', source: EUROPEPMC_IMPORT_SOURCE });
	});

	return { notices: [], aliases, skipped, retracted };
}

export async function fetchEuropePmcRecords(options: EuropePmcOptions = {}): Promise<EuropePmcRecord[]> {
	const fetchImpl = options.fetchImpl ?? fetch;
	const base = (options.baseUrl ?? 'https://www.ebi.ac.uk/europepmc/webservices/rest').replace(/\/$/, '');
	const limit = Math.max(1, Math.min(100, options.limit ?? 25));
	const query = options.query ?? 'RETRACTED:y';
	const url =
		`${base}/search?query=${encodeURIComponent(query)}` +
		`&format=json&resultType=core&pageSize=${limit}`;
	const response = await fetchImpl(url);
	if (!response.ok) throw new Error(`Europe PMC search failed: HTTP ${response.status}`);
	return parseEuropePmcResults((await response.json()) as EuropePmcJson);
}

export async function importEuropePmc(options: EuropePmcOptions = {}): Promise<EuropePmcReport> {
	return europePmcToReport(await fetchEuropePmcRecords(options));
}
