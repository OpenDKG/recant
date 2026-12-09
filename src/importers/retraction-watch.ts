import { parseIdentifier } from '../identifiers.js';
import { createNotice, NoticeValidationError } from '../notice.js';
import type { Alias, Notice } from '../types.js';
import { parseCsv, parseCsvStream } from './csv.js';

/**
 * Importer for the Retraction Watch database CSV, which Crossref distributes
 * openly. This is how Recant starts with useful data instead of an empty
 * register. Check the dataset's current terms before republishing it in bulk.
 *
 * Column names follow the published CSV (RetractionNature, OriginalPaperDOI,
 * RetractionDOI, RetractionDate, Reason and so on). Matching is case- and
 * space-insensitive so small header changes do not break the import.
 */

export const IMPORT_SOURCE = 'retraction-watch';
const ISSUER_NAME = 'Retraction Watch database (via Crossref)';

const NATURE_TO_KIND: Record<string, Notice['kind']> = {
	retraction: 'retraction',
	correction: 'correction',
	'expression of concern': 'expression-of-concern',
	reinstatement: 'reinstatement',
};

function normaliseKeys(row: Record<string, string>): Record<string, string> {
	return Object.fromEntries(Object.entries(row).map(([k, v]) => [k.toLowerCase().replace(/[\s_]/g, ''), v]));
}

function present(value: string | undefined): string | undefined {
	if (!value) return undefined;
	const v = value.trim();
	if (!v || /^(unavailable|n\/a|na|none|0)$/i.test(v)) return undefined;
	return v;
}

/** Retraction Watch dates look like "3/14/2021 0:00"; also accept ISO dates. */
export function toIsoDate(value: string | undefined): string | undefined {
	const v = present(value);
	if (!v) return undefined;
	const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
	if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
	const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(v);
	if (us) return `${us[3]}-${us[1]!.padStart(2, '0')}-${us[2]!.padStart(2, '0')}`;
	return undefined;
}

/** "+Duplication of Image;+Fabrication of Data;" -> "Duplication of Image; Fabrication of Data" */
export function cleanReason(value: string | undefined): string | undefined {
	const v = present(value);
	if (!v) return undefined;
	const parts = v
		.split(';')
		.map((p) => p.replace(/^\s*\+/, '').trim())
		.filter(Boolean);
	return parts.length > 0 ? parts.join('; ') : undefined;
}

export interface ImportReport {
	notices: Notice[];
	/** Typed DOI–PMID links found on the same row. */
	aliases: Alias[];
	/** Data record number (1 = first record after the header). Records can span lines. */
	skipped: { record: number; reason: string }[];
}

export interface ImportOptions {
	limit?: number;
	recordedBy?: string;
}

export interface RowResult {
	notice?: Notice;
	alias?: Alias;
	skipped?: { record: number; reason: string };
}

function aliasKey(alias: Alias): string {
	return `${alias.kind}\n${alias.from}\n${alias.to}`;
}

/** First usable http(s) URL in the URLS column, canonicalised. */
function firstUrl(value: string | undefined): string | undefined {
	const v = present(value);
	if (!v) return undefined;
	for (const part of v.split(/[;,\s]+/)) {
		if (!/^https?:\/\//i.test(part)) continue;
		const id = parseIdentifier(part);
		if (id) return id.iri;
	}
	return undefined;
}

function rowToResult(raw: Record<string, string>, record: number, options: ImportOptions): RowResult {
	const r = normaliseKeys(raw);
	const rawNature = present(r.retractionnature);
	if (!rawNature) return { skipped: { record, reason: 'no RetractionNature' } };
	const nature = rawNature.toLowerCase();
	const kind = NATURE_TO_KIND[nature];
	if (!kind) return { skipped: { record, reason: `unknown RetractionNature "${nature}"` } };

	const originalDoi = present(r.originalpaperdoi);
	const originalPmid = present(r.originalpaperpubmedid);
	let alias: Alias | undefined;
	if (originalDoi && originalPmid) {
		const doi = parseIdentifier(originalDoi);
		const pmid = parseIdentifier(`PMID ${originalPmid}`);
		if (doi?.scheme === 'doi' && pmid?.scheme === 'pmid') {
			alias = { from: doi.iri, to: pmid.iri, kind: 'same-work', source: IMPORT_SOURCE };
		}
	}
	const withAlias = (result: RowResult): RowResult => (alias ? { ...result, alias } : result);

	const subject = originalDoi ?? (originalPmid ? `PMID ${originalPmid}` : undefined);
	if (!subject) {
		return withAlias({ skipped: { record, reason: 'no DOI or PubMed id for the original paper' } });
	}
	const retractionDoi = present(r.retractiondoi);
	const retractionPmid = present(r.retractionpubmedid);
	const evidence = retractionDoi
		? `https://doi.org/${retractionDoi}`
		: retractionPmid
			? `https://pubmed.ncbi.nlm.nih.gov/${retractionPmid}/`
			: firstUrl(r.urls);
	if (!evidence) {
		return withAlias({
			skipped: { record, reason: 'no DOI, PubMed id or URLS link for the retraction notice' },
		});
	}
	const date = toIsoDate(r.retractiondate);
	if (!date) {
		return withAlias({ skipped: { record, reason: 'missing or unreadable RetractionDate' } });
	}
	try {
		const reason = cleanReason(r.reason);
		const notice = createNotice({
			subject,
			kind,
			date,
			evidenceUrl: evidence,
			...(retractionDoi ? { noticeDoi: retractionDoi } : {}),
			issuerKind: 'registry-import',
			issuerId: `importer:${IMPORT_SOURCE}`,
			issuerName: ISSUER_NAME,
			importSource: IMPORT_SOURCE,
			...(reason ? { reason } : {}),
			...(options.recordedBy ? { recordedBy: options.recordedBy } : {}),
		});
		return withAlias({ notice });
	} catch (error) {
		const message = error instanceof NoticeValidationError ? error.message : String(error);
		return withAlias({ skipped: { record, reason: message } });
	}
}

export function importRetractionWatch(csvText: string, options: ImportOptions = {}): ImportReport {
	const rows = parseCsv(csvText);
	const notices: Notice[] = [];
	const aliases: Alias[] = [];
	const skipped: ImportReport['skipped'] = [];
	const seen = new Set<string>();
	const aliasSeen = new Set<string>();

	rows.forEach((raw, index) => {
		if (options.limit !== undefined && notices.length >= options.limit) return;
		const result = rowToResult(raw, index + 1, options);
		if (result.alias && !aliasSeen.has(aliasKey(result.alias))) {
			aliasSeen.add(aliasKey(result.alias));
			aliases.push(result.alias);
		}
		if (result.skipped) skipped.push(result.skipped);
		if (result.notice) {
			if (seen.has(result.notice.id)) return;
			seen.add(result.notice.id);
			notices.push(result.notice);
		}
	});
	return { notices, aliases, skipped };
}

/**
 * Streaming form for the real ~67 MB CSV. One row is materialised at a time;
 * the file is never read into memory. The consumer records notices as they
 * arrive, so the CLI does not retain the full import either.
 */
export async function* importRetractionWatchStream(
	chunks: AsyncIterable<string | Buffer>,
	options: ImportOptions = {},
): AsyncGenerator<RowResult> {
	const seen = new Set<string>();
	const aliasSeen = new Set<string>();
	let count = 0;
	let record = 0;
	for await (const raw of parseCsvStream(chunks)) {
		record++;
		if (options.limit !== undefined && count >= options.limit) break;
		const result = rowToResult(raw, record, options);
		if (result.alias) {
			const key = aliasKey(result.alias);
			if (aliasSeen.has(key)) delete result.alias;
			else aliasSeen.add(key);
		}
		if (result.notice) {
			if (seen.has(result.notice.id)) delete result.notice;
			else {
				seen.add(result.notice.id);
				count++;
			}
		}
		if (result.notice || result.alias || result.skipped) yield result;
	}
}
