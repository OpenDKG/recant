import { parseIdentifier } from '../identifiers.js';
import { createNotice, NoticeValidationError } from '../notice.js';
import type { Alias, Notice } from '../types.js';

/**
 * PubMed E-utilities importer. A `Retraction Notice` record carries the notice
 * date and DOI and names the retracted paper through `CommentsCorrections
 * RefType="RetractionOf"`. A `Retracted Publication` record is the reverse
 * pointer; it is only usable when its notice is in the same batch, because the
 * paper's own date is not the notice date.
 *
 * The parser is deliberately limited to the fields Recant needs and is tested
 * against fixtures, never the live service.
 */

export const PUBMED_IMPORT_SOURCE = 'pubmed';
const ISSUER_NAME = 'PubMed';

export interface PubmedArticle {
	pmid: string;
	title?: string;
	doi?: string;
	date?: string;
	pubTypes: string[];
	/** PMIDs named by `RetractionOf` (this record is the notice). */
	retractionOf: string[];
	/** PMIDs named by `RetractionIn` (this record is the retracted paper). */
	retractionIn: string[];
}

export interface PubmedReport {
	notices: Notice[];
	aliases: Alias[];
	skipped: { record: number; reason: string }[];
}

export interface PubmedFetchOptions {
	fetchImpl?: typeof fetch;
	baseUrl?: string;
	query?: string;
	limit?: number;
	apiKey?: string;
	/** ISO date; restricts esearch by Entrez date for incremental sync. */
	since?: string;
}

export interface PubmedOptions extends PubmedFetchOptions {
	recordedBy?: string;
}

function decodeXml(value: string): string {
	return value
		.replace(/<[^>]+>/g, '')
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'")
		.replace(/&amp;/g, '&')
		.replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
		.replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
		.replace(/\s+/g, ' ')
		.trim();
}

const MONTHS: Record<string, string> = {
	jan: '01',
	feb: '02',
	mar: '03',
	apr: '04',
	may: '05',
	jun: '06',
	jul: '07',
	aug: '08',
	sep: '09',
	oct: '10',
	nov: '11',
	dec: '12',
};

function monthNumber(value: string | undefined): string {
	if (!value) return '01';
	const key = value.trim().toLowerCase();
	if (MONTHS[key]) return MONTHS[key]!;
	const number = Number.parseInt(key, 10);
	return Number.isFinite(number) && number >= 1 && number <= 12 ? String(number).padStart(2, '0') : '01';
}

function pubDate(block: string): string | undefined {
	const dateBlock =
		/<PubDate>([\s\S]*?)<\/PubDate>/.exec(block)?.[1] ??
		/<ArticleDate[^>]*>([\s\S]*?)<\/ArticleDate>/.exec(block)?.[1];
	if (!dateBlock) return undefined;
	const year =
		/<Year>(\d{4})<\/Year>/.exec(dateBlock)?.[1] ??
		/(\d{4})/.exec(dateBlock)?.[1];
	if (!year) return undefined;
	const month = /<Month>([^<]+)<\/Month>/.exec(dateBlock)?.[1] ?? /(\d{2})/.exec(dateBlock)?.[1];
	const day = /<Day>(\d{1,2})<\/Day>/.exec(dateBlock)?.[1] ?? '01';
	return `${year}-${monthNumber(month)}-${day.padStart(2, '0')}`;
}

function relatedPmids(block: string, refType: 'RetractionOf' | 'RetractionIn'): string[] {
	const out: string[] = [];
	const re = /<CommentsCorrections\b[^>]*RefType="([^"]+)"[^>]*>([\s\S]*?)<\/CommentsCorrections>/gi;
	for (const match of block.matchAll(re)) {
		if (match[1]!.toLowerCase() !== refType.toLowerCase()) continue;
		for (const pmid of match[2]!.matchAll(/<PMID[^>]*>(\d+)<\/PMID>/gi)) out.push(pmid[1]!);
	}
	return [...new Set(out)];
}

export function parsePubmedXml(xml: string): PubmedArticle[] {
	const articles: PubmedArticle[] = [];
	for (const match of xml.matchAll(/<PubmedArticle[^>]*>([\s\S]*?)<\/PubmedArticle>/gi)) {
		const block = match[1]!;
		const pmid = /<PMID[^>]*>(\d+)<\/PMID>/.exec(block)?.[1];
		if (!pmid) continue;
		const title = /<ArticleTitle>([\s\S]*?)<\/ArticleTitle>/.exec(block)?.[1];
		const doi = /<ArticleId IdType="doi">([^<]+)<\/ArticleId>/i.exec(block)?.[1];
		const pubTypes = [...block.matchAll(/<PublicationType[^>]*>([^<]+)<\/PublicationType>/gi)].map((m) =>
			decodeXml(m[1]!),
		);
		articles.push({
			pmid,
			...(title ? { title: decodeXml(title) } : {}),
			...(doi ? { doi: decodeXml(doi) } : {}),
			...(pubDate(block) ? { date: pubDate(block)! } : {}),
			pubTypes,
			retractionOf: relatedPmids(block, 'RetractionOf'),
			retractionIn: relatedPmids(block, 'RetractionIn'),
		});
	}
	return articles;
}

export function pubmedArticlesToReport(
	articles: readonly PubmedArticle[],
	options: { recordedBy?: string } = {},
): PubmedReport {
	const notices: Notice[] = [];
	const aliases: Alias[] = [];
	const skipped: PubmedReport['skipped'] = [];
	const seen = new Set<string>();
	const aliasSeen = new Set<string>();
	const byPmid = new Map(articles.map((article) => [article.pmid, article]));

	articles.forEach((article, index) => {
		const record = index + 1;
		if (!article.date) {
			skipped.push({ record, reason: 'missing or unreadable PubMed publication date' });
			return;
		}
		const pmidIri = `https://pubmed.ncbi.nlm.nih.gov/${article.pmid}/`;
		const isNotice = article.pubTypes.some((type) => /^retraction notice$/i.test(type));
		const isRetracted = article.pubTypes.some((type) => /^retracted publication$/i.test(type));

		if (isNotice) {
			if (article.retractionOf.length === 0) {
				skipped.push({ record, reason: 'Retraction Notice has no RetractionOf link' });
				return;
			}
			for (const related of article.retractionOf) {
				try {
					const notice = createNotice({
						subject: `https://pubmed.ncbi.nlm.nih.gov/${related}/`,
						kind: 'retraction',
						date: article.date,
						evidenceUrl: pmidIri,
						...(article.doi ? { noticeDoi: article.doi } : {}),
						issuerKind: 'registry-import',
						issuerId: `importer:${PUBMED_IMPORT_SOURCE}`,
						issuerName: ISSUER_NAME,
						importSource: PUBMED_IMPORT_SOURCE,
						...(options.recordedBy ? { recordedBy: options.recordedBy } : {}),
					});
					if (!seen.has(notice.id)) {
						seen.add(notice.id);
						notices.push(notice);
					}
				} catch (error) {
					const message = error instanceof NoticeValidationError ? error.message : String(error);
					skipped.push({ record, reason: message });
				}
			}
			return;
		}

		if (isRetracted) {
			const noticeArticle = article.retractionIn
				.map((pmid) => byPmid.get(pmid))
				.find((candidate): candidate is PubmedArticle => Boolean(candidate?.date));
			if (!noticeArticle) {
				skipped.push({
					record,
					reason: 'Retracted Publication has no Retraction Notice record in this batch',
				});
				return;
			}
			try {
				const notice = createNotice({
					subject: pmidIri,
					kind: 'retraction',
					date: noticeArticle.date!,
					evidenceUrl: `https://pubmed.ncbi.nlm.nih.gov/${noticeArticle.pmid}/`,
					...(noticeArticle.doi ? { noticeDoi: noticeArticle.doi } : {}),
					issuerKind: 'registry-import',
					issuerId: `importer:${PUBMED_IMPORT_SOURCE}`,
					issuerName: ISSUER_NAME,
					importSource: PUBMED_IMPORT_SOURCE,
					...(options.recordedBy ? { recordedBy: options.recordedBy } : {}),
				});
				if (!seen.has(notice.id)) {
					seen.add(notice.id);
					notices.push(notice);
				}
				const doi = article.doi ? parseIdentifier(article.doi) : undefined;
				if (doi?.scheme === 'doi') {
					const key = `${pmidIri}\n${doi.iri}`;
					if (!aliasSeen.has(key)) {
						aliasSeen.add(key);
						aliases.push({ from: pmidIri, to: doi.iri, kind: 'same-work', source: PUBMED_IMPORT_SOURCE });
					}
				}
			} catch (error) {
				const message = error instanceof NoticeValidationError ? error.message : String(error);
				skipped.push({ record, reason: message });
			}
			return;
		}

		skipped.push({ record, reason: 'not a Retraction Notice or Retracted Publication' });
	});

	return { notices, aliases, skipped };
}

export async function fetchPubmedArticles(options: PubmedFetchOptions = {}): Promise<PubmedArticle[]> {
	const fetchImpl = options.fetchImpl ?? fetch;
	const base = (options.baseUrl ?? 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils').replace(/\/$/, '');
	const limit = Math.max(1, Math.min(200, options.limit ?? 20));
	const query = options.query ?? '"Retraction Notice"[pt]';
	const key = options.apiKey ? `&api_key=${encodeURIComponent(options.apiKey)}` : '';
	const since = options.since?.trim();
	const today = new Date().toISOString().slice(0, 10).replace(/-/g, '/');
	const dateFilter = since
		? `&datetype=edat&mindate=${since.replace(/-/g, '/')}&maxdate=${today}`
		: '';
	const searchUrl =
		`${base}/esearch.fcgi?db=pubmed&term=${encodeURIComponent(query)}` +
		`&retmode=json&retmax=${limit}&sort=date${dateFilter}${key}`;
	const searchResponse = await fetchImpl(searchUrl);
	if (!searchResponse.ok) throw new Error(`PubMed esearch failed: HTTP ${searchResponse.status}`);
	const search = (await searchResponse.json()) as { esearchresult?: { idlist?: string[] } };
	const ids = search.esearchresult?.idlist ?? [];
	if (ids.length === 0) return [];
	const fetchUrl = `${base}/efetch.fcgi?db=pubmed&id=${ids.join(',')}&retmode=xml${key}`;
	const fetchResponse = await fetchImpl(fetchUrl);
	if (!fetchResponse.ok) throw new Error(`PubMed efetch failed: HTTP ${fetchResponse.status}`);
	return parsePubmedXml(await fetchResponse.text());
}

export async function importPubmed(options: PubmedOptions = {}): Promise<PubmedReport> {
	return pubmedArticlesToReport(await fetchPubmedArticles(options), {
		...(options.recordedBy ? { recordedBy: options.recordedBy } : {}),
	});
}
