import { extractIdentifiers, parseIdentifier } from './identifiers.js';
import type { Register } from './register.js';
import type { SyncStore } from './sync.js';
import type { TrustRegistry } from './trust.js';
import type { Alias, Coverage, CoverageSource, SourceIdentifier, SourceVerdict } from './types.js';
import { computeVerdicts } from './verdict.js';

export interface CheckRequest {
	/** Free text to scan for DOIs, arXiv ids, PMIDs and URLs. */
	text?: string;
	/** Identifiers given one by one. */
	identifiers?: readonly string[];
}

export interface CheckResult {
	checked: number;
	/** Inputs that could not be read as an identifier. */
	unrecognised: string[];
	results: (SourceVerdict & { input: SourceIdentifier })[];
}

export const MAX_SOURCES_PER_CHECK = 200;

export interface CheckOptions {
	trust?: TrustRegistry;
	/** Sync state used for per-source coverage freshness. */
	sync?: SyncStore;
}

export async function checkSources(
	register: Register,
	request: CheckRequest,
	options: CheckOptions = {},
): Promise<CheckResult> {
	const ids = new Map<string, SourceIdentifier>();
	const unrecognised: string[] = [];
	if (request.text) for (const id of extractIdentifiers(request.text)) ids.set(id.iri, id);
	for (const raw of request.identifiers ?? []) {
		const id = parseIdentifier(raw);
		if (id) ids.set(id.iri, id);
		else unrecognised.push(raw);
	}
	const inputs = [...ids.values()].slice(0, MAX_SOURCES_PER_CHECK);
	const subjects = inputs.map((i) => i.iri);
	const aliasRows = register.aliases && subjects.length > 0 ? await register.aliases(subjects) : [];
	const aliases = new Map<string, Alias[]>();
	const lookupSubjects = new Set(subjects);
	for (const alias of aliasRows) {
		// Only same-work links propagate in v0.1.1. A preprint or prior version is
		// stored as a relation but must not silently inherit an unrelated verdict.
		if (alias.kind !== 'same-work') continue;
		lookupSubjects.add(alias.from);
		lookupSubjects.add(alias.to);
		for (const key of [alias.from, alias.to]) {
			const list = aliases.get(key) ?? [];
			list.push(alias);
			aliases.set(key, list);
		}
	}
	const notices = lookupSubjects.size > 0 ? await register.lookup([...lookupSubjects]) : [];
	const info = register.info ? await register.info() : undefined;
	const sourceSet = new Set<string>([info?.backend ?? 'local']);
	const syncCursors = options.sync
		? await options.sync.listCursors().catch(() => [])
		: [];
	for (const cursor of syncCursors) sourceSet.add(cursor.source);
	const sourceSync: CoverageSource[] = syncCursors.map((cursor) => ({
		source: cursor.source,
		lastSyncedAt: cursor.updatedAt,
		...(cursor.cursor ? { cursor: cursor.cursor } : {}),
	}));
	if (sourceSync.length === 0 && info?.lastModified) {
		sourceSync.push({ source: info.backend, lastSyncedAt: info.lastModified });
	}
	const timestamps = [info?.lastModified, ...syncCursors.map((cursor) => cursor.updatedAt)].filter(
		(value): value is string => Boolean(value),
	);
	const lastSyncedAt = timestamps.sort().at(-1);
	for (const notice of notices) {
		if (notice.importSource && /^[a-z0-9-]{1,40}$/.test(notice.importSource)) sourceSet.add(notice.importSource);
	}
	const sources = [...sourceSet].sort();
	const baseCoverage = {
		sources,
		...(sourceSync.length > 0 ? { sourceSync } : {}),
		...(lastSyncedAt ? { lastSyncedAt } : {}),
	};
	const coverageBySubject = new Map(
		subjects.map((subject, i) => {
			const input = inputs[i]!;
			const coverage: Coverage = {
				...baseCoverage,
				entityType: input.scheme === 'url' ? 'other' : 'paper',
				venueInCoverage: input.scheme !== 'url',
				outOfScope: false,
			};
			return [subject, coverage] as const;
		}),
	);
	const verdicts = computeVerdicts(subjects, notices, {
		trust: options.trust,
		aliases,
		coverage: (subject) => coverageBySubject.get(subject) ?? {
			...baseCoverage,
			entityType: 'other',
			venueInCoverage: false,
			outOfScope: false,
		},
	});
	return {
		checked: inputs.length,
		unrecognised,
		results: verdicts.map((v, i) => ({ ...v, input: inputs[i]! })),
	};
}

const ORDER = { 'do-not-cite': 0, caution: 1, 'no-active-notice': 2, 'not-in-register': 3 } as const;

/** Human-readable report, most serious first. */
export function formatCheck(result: CheckResult): string {
	if (result.checked === 0) {
		return result.unrecognised.length > 0
			? `No recognisable sources. Could not read: ${result.unrecognised.join(', ')}`
			: 'No DOIs, arXiv ids, PubMed ids or URLs found.';
	}
	const label = {
		'do-not-cite': 'DO NOT CITE',
		caution: 'CAUTION',
		'no-active-notice': 'NO ACTIVE NOTICE — history exists',
		'not-in-register': 'NO NOTICES — not verified',
	};
	const lines = [...result.results]
		.sort((a, b) => ORDER[a.verdict] - ORDER[b.verdict])
		.map((r) => {
			const instead = r.citeInstead ? `\n    cite instead: ${r.citeInstead}` : '';
			const via = r.matchedViaAlias
				? `\n    matched via ${r.matchedViaAlias.kind}: ${r.matchedViaAlias.iri}`
				: '';
			const coverage = r.coverage.outOfScope
				? '\n    coverage: issuer authority is out of scope'
				: !r.coverage.venueInCoverage
					? '\n    coverage: source type not covered (papers only)'
					: '';
			return `[${label[r.verdict]}] ${r.input.scheme}:${r.input.value}\n    ${r.summary}${via}${coverage}${instead}`;
		});
	if (result.unrecognised.length > 0) lines.push(`Could not read: ${result.unrecognised.join(', ')}`);
	return lines.join('\n');
}
