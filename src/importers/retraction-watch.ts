import { parseIdentifier } from '../identifiers.js';
import { createNotice, NoticeValidationError } from '../notice.js';
import type { Alias, Notice } from '../types.js';
import { parseCsv } from './csv.js';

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

export function importRetractionWatch(csvText: string, options: { limit?: number; recordedBy?: string } = {}): ImportReport {
	const rows = parseCsv(csvText);
	const notices: Notice[] = [];
	const aliases: Alias[] = [];
	const skipped: ImportReport['skipped'] = [];
	const seen = new Set<string>();
	const aliasSeen = new Set<string>();

	rows.forEach((raw, index) => {
		if (options.limit !== undefined && notices.length >= options.limit) return;
		const record = index + 1;
		const r = normaliseKeys(raw);
		const rawNature = present(r.retractionnature);
		if (!rawNature) {
			skipped.push({ record, reason: 'no RetractionNature' });
			return;
		}
		const nature = rawNature.toLowerCase();
		const kind = NATURE_TO_KIND[nature];
		if (!kind) {
			skipped.push({ record, reason: `unknown RetractionNature "${nature}"` });
			return;
		}
		const originalDoi = present(r.originalpaperdoi);
		const originalPmid = present(r.originalpaperpubmedid);
		if (originalDoi && originalPmid) {
			const doi = parseIdentifier(originalDoi);
			const pmid = parseIdentifier(`PMID ${originalPmid}`);
			if (doi?.scheme === 'doi' && pmid?.scheme === 'pmid') {
				const key = `${doi.iri}\n${pmid.iri}`;
				if (!aliasSeen.has(key)) {
					aliasSeen.add(key);
					aliases.push({ from: doi.iri, to: pmid.iri, kind: 'same-work', source: IMPORT_SOURCE });
				}
			}
		}
		const subject = originalDoi ?? (originalPmid ? `PMID ${originalPmid}` : undefined);
		if (!subject) {
			skipped.push({ record, reason: 'no DOI or PubMed id for the original paper' });
			return;
		}
		const retractionDoi = present(r.retractiondoi);
		const retractionPmid = present(r.retractionpubmedid);
		const evidence = retractionDoi
			? `https://doi.org/${retractionDoi}`
			: retractionPmid
				? `https://pubmed.ncbi.nlm.nih.gov/${retractionPmid}/`
				: undefined;
		if (!evidence) {
			skipped.push({ record, reason: 'no DOI or PubMed id for the retraction notice' });
			return;
		}
		const date = toIsoDate(r.retractiondate);
		if (!date) {
			skipped.push({ record, reason: 'missing or unreadable RetractionDate' });
			return;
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
			if (seen.has(notice.id)) return;
			seen.add(notice.id);
			notices.push(notice);
		} catch (error) {
			const message = error instanceof NoticeValidationError ? error.message : String(error);
			skipped.push({ record, reason: message });
		}
	});
	return { notices, aliases, skipped };
}
