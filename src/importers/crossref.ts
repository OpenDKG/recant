import { parseIdentifier } from '../identifiers.js';
import { createNotice, NoticeValidationError } from '../notice.js';
import type { Alias, Notice, NoticeKind } from '../types.js';

/**
 * Crossref reports an update on the notice's own work record through
 * `update-to` (the paper the notice points at) and `updated-by` (the reverse
 * pointer on the paper). Recant imports the notice direction: one observation
 * per `update-to` entry, keyed by the notice DOI.
 *
 * Crossref's live `update-type` values are dirty (case variants, typos,
 * numeric junk). Known values are normalised; unknown values throw instead of
 * being treated as a clean record.
 */

export const CROSSREF_IMPORT_SOURCE = 'crossref';

const UPDATE_KIND: Record<string, NoticeKind> = {
	retraction: 'retraction',
	partial_retraction: 'retraction',
	correction: 'correction',
	erratum: 'correction',
	corrigendum: 'correction',
	addendum: 'correction',
	clarification: 'correction',
	new_edition: 'correction',
	new_version: 'correction',
	expression_of_concern: 'expression-of-concern',
	withdrawal: 'withdrawal',
	removal: 'withdrawal',
};

export function normalizeUpdateType(raw: string): string {
	return raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
}

export function kindForUpdateType(raw: string): NoticeKind {
	const kind = UPDATE_KIND[normalizeUpdateType(raw)];
	if (!kind) throw new Error(`Unknown Crossref update type "${raw}"`);
	return kind;
}

export interface CrossrefUpdate {
	doi: string;
	type: string;
	label?: string;
}

export interface CrossrefWork {
	doi: string;
	title?: string;
	date?: string;
	updates: CrossrefUpdate[];
}

export interface CrossrefReport {
	notices: Notice[];
	aliases: Alias[];
	skipped: { record: number; reason: string }[];
}

export interface CrossrefOptions {
	fetchImpl?: typeof fetch;
	baseUrl?: string;
	filter?: string;
	limit?: number;
	mailto?: string;
	recordedBy?: string;
	/** ISO date; adds from-created-date for incremental sync. */
	since?: string;
}

interface CrossrefJson {
	message?: {
		items?: Array<{
			DOI?: string;
			title?: string[];
			published?: { 'date-parts'?: number[][] };
			issued?: { 'date-parts'?: number[][] };
			'update-to'?: Array<{ DOI?: string; type?: string; label?: string }>;
			updateTo?: Array<{ DOI?: string; type?: string; label?: string }>;
		}>;
	};
}

function dateFrom(parts: number[][] | undefined): string | undefined {
	const first = parts?.[0];
	if (!first || first.length === 0 || !first[0]) return undefined;
	const year = String(first[0]).padStart(4, '0');
	const month = String(first[1] ?? 1).padStart(2, '0');
	const day = String(first[2] ?? 1).padStart(2, '0');
	return `${year}-${month}-${day}`;
}

export function parseCrossrefWorks(json: CrossrefJson): CrossrefWork[] {
	const items = json.message?.items ?? [];
	return items
		.filter((item): item is typeof item & { DOI: string } => typeof item.DOI === 'string')
		.map((item) => {
			const rawUpdates = item['update-to'] ?? item.updateTo ?? [];
			return {
				doi: item.DOI,
				...(item.title?.[0] ? { title: item.title[0] } : {}),
				...(dateFrom(item.published?.['date-parts'] ?? item.issued?.['date-parts'])
					? { date: dateFrom(item.published?.['date-parts'] ?? item.issued?.['date-parts'])! }
					: {}),
				updates: rawUpdates
					.filter((entry): entry is { DOI: string; type: string; label?: string } =>
						typeof entry.DOI === 'string' && typeof entry.type === 'string',
					)
					.map((entry) => ({
						doi: entry.DOI,
						type: entry.type,
						...(entry.label ? { label: entry.label } : {}),
					})),
			};
		});
}

export function crossrefWorksToReport(
	works: readonly CrossrefWork[],
	options: { recordedBy?: string } = {},
): CrossrefReport {
	const notices: Notice[] = [];
	const aliases: Alias[] = [];
	const skipped: CrossrefReport['skipped'] = [];
	const seen = new Set<string>();

	works.forEach((work, index) => {
		const record = index + 1;
		if (!work.date) {
			skipped.push({ record, reason: 'missing or unreadable Crossref publication date' });
			return;
		}
		if (work.updates.length === 0) {
			skipped.push({ record, reason: 'no update-to entries' });
			return;
		}
		for (const update of work.updates) {
			const kind = kindForUpdateType(update.type);
			const target = parseIdentifier(update.doi);
			if (target?.scheme !== 'doi') {
				skipped.push({ record, reason: `update-to is not a DOI: "${update.doi}"` });
				continue;
			}
			try {
				const notice = createNotice({
					subject: target.iri,
					kind,
					date: work.date,
					evidenceUrl: `https://doi.org/${work.doi}`,
					noticeDoi: work.doi,
					issuerKind: 'registry-import',
					issuerId: `importer:${CROSSREF_IMPORT_SOURCE}`,
					issuerName: 'Crossref',
					importSource: CROSSREF_IMPORT_SOURCE,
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
	});

	return { notices, aliases, skipped };
}

export async function fetchCrossrefWorks(options: CrossrefOptions = {}): Promise<CrossrefWork[]> {
	const fetchImpl = options.fetchImpl ?? fetch;
	const base = (options.baseUrl ?? 'https://api.crossref.org').replace(/\/$/, '');
	const limit = Math.max(1, Math.min(100, options.limit ?? 20));
	const filter = [
		options.filter ?? 'update-type:retraction',
		...(options.since ? [`from-created-date:${options.since}`] : []),
	].join(',');
	const mailto = options.mailto ? `&mailto=${encodeURIComponent(options.mailto)}` : '';
	const url = `${base}/works?filter=${encodeURIComponent(filter)}&rows=${limit}${mailto}`;
	const response = await fetchImpl(url);
	if (!response.ok) throw new Error(`Crossref works request failed: HTTP ${response.status}`);
	return parseCrossrefWorks((await response.json()) as CrossrefJson);
}

export async function importCrossref(options: CrossrefOptions = {}): Promise<CrossrefReport> {
	return crossrefWorksToReport(await fetchCrossrefWorks(options), {
		...(options.recordedBy ? { recordedBy: options.recordedBy } : {}),
	});
}
