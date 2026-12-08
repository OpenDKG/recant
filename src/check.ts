import { extractIdentifiers, parseIdentifier } from './identifiers.js';
import type { Register } from './register.js';
import type { TrustRegistry } from './trust.js';
import type { SourceIdentifier, SourceVerdict } from './types.js';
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
	const notices = subjects.length > 0 ? await register.lookup(subjects) : [];
	const verdicts = computeVerdicts(subjects, notices, { trust: options.trust });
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
			return `[${label[r.verdict]}] ${r.input.scheme}:${r.input.value}\n    ${r.summary}${instead}`;
		});
	if (result.unrecognised.length > 0) lines.push(`Could not read: ${result.unrecognised.join(', ')}`);
	return lines.join('\n');
}
