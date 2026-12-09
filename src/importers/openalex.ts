import { parseIdentifier } from '../identifiers.js';
import type { Alias, Notice } from '../types.js';

/**
 * OpenAlex is alias enrichment and pulled-work detection in Recant, not a
 * primary retraction source: `is_retracted` collapses retraction kinds and has
 * had false positives. Pulled works are excluded from list results unless
 * `include_pulled=true`, so that flag is always sent.
 *
 * OpenAlex requires an API key in production (since 2026-02-13). The importer
 * passes one when supplied; tests never use the live service.
 */

export const OPENALEX_IMPORT_SOURCE = 'openalex';

export interface OpenAlexWork {
	doi?: string;
	pmid?: string;
	title?: string;
	date?: string;
	isRetracted: boolean;
}

export interface OpenAlexReport {
	/** OpenAlex is alias/pulled-work enrichment only. */
	notices: Notice[];
	aliases: Alias[];
	skipped: { record: number; reason: string }[];
	/** Works marked is_retracted (not a verdict; a lead to verify elsewhere). */
	pulled: number;
}

export interface OpenAlexOptions {
	fetchImpl?: typeof fetch;
	baseUrl?: string;
	filter?: string;
	limit?: number;
	apiKey?: string;
	/** ISO date; adds from_updated_date for incremental sync. */
	since?: string;
}

interface OpenAlexJson {
	results?: Array<{
		doi?: string;
		ids?: { pmid?: string };
		title?: string;
		publication_date?: string;
		is_retracted?: boolean;
	}>;
}

function shortPmid(value: string | undefined): string | undefined {
	if (!value) return undefined;
	const match = /(\d{1,9})\/?$/.exec(value);
	return match?.[1];
}

export function parseOpenAlexWorks(json: OpenAlexJson): OpenAlexWork[] {
	return (json.results ?? []).map((raw) => ({
		...(raw.doi ? { doi: raw.doi } : {}),
		...(shortPmid(raw.ids?.pmid) ? { pmid: shortPmid(raw.ids?.pmid) } : {}),
		...(raw.title ? { title: raw.title } : {}),
		...(raw.publication_date ? { date: raw.publication_date.slice(0, 10) } : {}),
		isRetracted: raw.is_retracted === true,
	}));
}

export function openAlexToReport(works: readonly OpenAlexWork[]): OpenAlexReport {
	const aliases: Alias[] = [];
	const skipped: OpenAlexReport['skipped'] = [];
	const seen = new Set<string>();
	let pulled = 0;

	works.forEach((work, index) => {
		const record = index + 1;
		if (work.isRetracted) pulled++;
		const doi = work.doi ? parseIdentifier(work.doi) : undefined;
		const pmid = work.pmid ? parseIdentifier(`PMID ${work.pmid}`) : undefined;
		if (doi?.scheme !== 'doi' || pmid?.scheme !== 'pmid') {
			skipped.push({ record, reason: 'no usable DOI and PMID pair for a same-work alias' });
			return;
		}
		const key = `${doi.iri}\n${pmid.iri}`;
		if (seen.has(key)) return;
		seen.add(key);
		aliases.push({ from: doi.iri, to: pmid.iri, kind: 'same-work', source: OPENALEX_IMPORT_SOURCE });
	});

	return { notices: [], aliases, skipped, pulled };
}

export async function fetchOpenAlexWorks(options: OpenAlexOptions = {}): Promise<OpenAlexWork[]> {
	const fetchImpl = options.fetchImpl ?? fetch;
	const base = (options.baseUrl ?? 'https://api.openalex.org').replace(/\/$/, '');
	const limit = Math.max(1, Math.min(100, options.limit ?? 25));
	const filter = [
		options.filter ?? 'is_retracted:true',
		...(options.since ? [`from_updated_date:${options.since}`] : []),
	].join(',');
	const apiKey = options.apiKey ? `&api_key=${encodeURIComponent(options.apiKey)}` : '';
	const url =
		`${base}/works?filter=${encodeURIComponent(filter)}&per-page=${limit}` +
		`&include_pulled=true${apiKey}`;
	const response = await fetchImpl(url);
	if (!response.ok) throw new Error(`OpenAlex works request failed: HTTP ${response.status}`);
	return parseOpenAlexWorks((await response.json()) as OpenAlexJson);
}

export async function importOpenAlex(options: OpenAlexOptions = {}): Promise<OpenAlexReport> {
	return openAlexToReport(await fetchOpenAlexWorks(options));
}
