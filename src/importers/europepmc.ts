import { parseIdentifier } from '../identifiers.js';
import { createNotice, NoticeValidationError } from '../notice.js';
import type { Alias, Notice } from '../types.js';

/**
 * Europe PMC carries two useful things: `commentCorrectionList` links that
 * join PMID/DOI/PMCID, and `Retraction of` records that are dated retraction
 * notices. The live `PUB_TYPE:"Retraction Notice"` query is the default.
 * `Retraction in` records on the retracted paper are used for aliases only,
 * because that record's date is the paper date, not the notice date.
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
	notices: Notice[];
	aliases: Alias[];
	skipped: { record: number; reason: string }[];
	/** Records that carry a retraction in/of link. */
	retracted: number;
}

export interface EuropePmcOptions {
	fetchImpl?: typeof fetch;
	baseUrl?: string;
	query?: string;
	limit?: number;
	/** ISO date; adds a FIRST_PDATE lower bound for incremental sync. */
	since?: string;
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
			retracted: commentCorrections.some((entry) => /retraction (?:in|of)/i.test(entry.type ?? '')),
			commentCorrections,
		};
	});
}

export function europePmcToReport(records: readonly EuropePmcRecord[]): EuropePmcReport {
	const notices: Notice[] = [];
	const aliases: Alias[] = [];
	const skipped: EuropePmcReport['skipped'] = [];
	const seenAlias = new Set<string>();
	const seenNotice = new Set<string>();
	let retracted = 0;

	records.forEach((record, index) => {
		const recordNumber = index + 1;
		if (record.retracted) retracted++;

		const pmid = record.pmid ? parseIdentifier(`PMID ${record.pmid}`) : undefined;
		const doi = record.doi ? parseIdentifier(record.doi) : undefined;
		if (pmid?.scheme === 'pmid' && doi?.scheme === 'doi') {
			const key = `${pmid.iri}\n${doi.iri}`;
			if (!seenAlias.has(key)) {
				seenAlias.add(key);
				aliases.push({ from: pmid.iri, to: doi.iri, kind: 'same-work', source: EUROPEPMC_IMPORT_SOURCE });
			}
		}

		const related = record.commentCorrections.filter(
			(entry) => /retraction of/i.test(entry.type ?? '') && entry.id && /^\d+$/.test(entry.id),
		);
		if (related.length > 0) {
			if (!pmid || !record.date) {
				skipped.push({
					record: recordNumber,
					reason: 'Retraction of link without a notice PMID and date',
				});
			} else {
				for (const link of related) {
					try {
						const notice = createNotice({
							subject: `https://pubmed.ncbi.nlm.nih.gov/${link.id}/`,
							kind: 'retraction',
							date: record.date,
							evidenceUrl: pmid.iri,
							...(doi?.scheme === 'doi' ? { noticeDoi: doi.value } : {}),
							issuerKind: 'registry-import',
							issuerId: `importer:${EUROPEPMC_IMPORT_SOURCE}`,
							issuerName: 'Europe PMC',
							importSource: EUROPEPMC_IMPORT_SOURCE,
						});
						if (!seenNotice.has(notice.id)) {
							seenNotice.add(notice.id);
							notices.push(notice);
						}
					} catch (error) {
						const message = error instanceof NoticeValidationError ? error.message : String(error);
						skipped.push({ record: recordNumber, reason: message });
					}
				}
			}
		}

		if (pmid?.scheme !== 'pmid' || doi?.scheme !== 'doi') {
			if (related.length === 0) {
				skipped.push({
					record: recordNumber,
					reason: 'no usable PMID and DOI pair for a same-work alias',
				});
			}
		}
	});

	return { notices, aliases, skipped, retracted };
}

export async function fetchEuropePmcRecords(options: EuropePmcOptions = {}): Promise<EuropePmcRecord[]> {
	const fetchImpl = options.fetchImpl ?? fetch;
	const base = (options.baseUrl ?? 'https://www.ebi.ac.uk/europepmc/webservices/rest').replace(/\/$/, '');
	const limit = Math.max(1, Math.min(100, options.limit ?? 25));
	const query = options.query ?? 'PUB_TYPE:"Retraction Notice"';
	const withSince = options.since
		? `${query} AND FIRST_PDATE:[${options.since} TO 3000-12-31]`
		: query;
	const url =
		`${base}/search?query=${encodeURIComponent(withSince)}` +
		`&format=json&resultType=core&pageSize=${limit}`;
	const response = await fetchImpl(url);
	if (!response.ok) throw new Error(`Europe PMC search failed: HTTP ${response.status}`);
	return parseEuropePmcResults((await response.json()) as EuropePmcJson);
}

export async function importEuropePmc(options: EuropePmcOptions = {}): Promise<EuropePmcReport> {
	return europePmcToReport(await fetchEuropePmcRecords(options));
}
