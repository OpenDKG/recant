import { authorityOf, emptyTrustRegistry, TIER_WEIGHT, type TrustRegistry } from './trust.js';
import type {
	Alias,
	Corroboration,
	Coverage,
	IssuerKind,
	Notice,
	SourceVerdict,
	TraceEffect,
	TraceEntry,
	VerdictTrace,
} from './types.js';

/**
 * How much weight a notice carries depends on who issued it. A retraction
 * notice from the publisher is authoritative; the same claim from an anonymous
 * community reporter is a lead to check, not a fact.
 *
 * Untrusted issuers are capped at `caution`; see trust.ts for the scoped
 * registry that actually grants authority in v0.1.1.
 */
export const ISSUER_WEIGHT: Record<IssuerKind, number> = {
	publisher: 1,
	journal: 1,
	author: 1,
	'registry-import': 0.9,
	'fact-checker': 0.8,
	community: 0.3,
};

/** Notices at or above this weight are treated as authoritative. */
export const AUTHORITATIVE = 0.8;

/**
 * Sources that republish the same underlying records are one source family.
 * Crossref's retraction data is the Retraction Watch dataset, so an RW-style
 * and a Crossref-style observation corroborate the event once, not twice.
 */
export function independenceGroup(issuerId: string): string {
	if (issuerId === 'importer:crossref' || issuerId === 'importer:retraction-watch') {
		return 'retraction-watch';
	}
	return issuerId;
}

export function corroborationOf(notices: readonly Notice[]): Corroboration {
	const issuers = [...new Set(notices.map((n) => n.issuer.id))].sort();
	const groups = new Set(notices.map((n) => independenceGroup(n.issuer.id)));
	return { observations: notices.length, independent: groups.size, issuers };
}

/**
 * Replay order is independent of local state: date first, then the notice id.
 * recordedAt is not part of the id, so it must not decide a verdict.
 */
function chronological(a: Notice, b: Notice): number {
	if (a.date !== b.date) return a.date < b.date ? -1 : 1;
	return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Work out what an agent should do with a source, given every notice recorded
 * against it. Notices are replayed oldest first, so a reinstatement after a
 * retraction clears it, and a later retraction after a correction wins.
 *
 * "no-active-notice" and "not-in-register" are deliberately not called "safe"
 * or "verified": the register only knows about problems someone has recorded.
 */
export interface VerdictOptions {
	/** The registry that grants authority. Defaults to an empty registry: nothing is trusted. */
	trust?: TrustRegistry;
	/** Typed identifier links keyed by each endpoint IRI. */
	aliases?: ReadonlyMap<string, Alias[]>;
	/** Coverage metadata, shared or computed per subject. */
	coverage?: Coverage | ((subject: string) => Coverage);
}

const DEFAULT_COVERAGE: Coverage = {
	sources: [],
	entityType: 'paper',
	venueInCoverage: false,
	outOfScope: false,
};

export function computeVerdict(
	subject: string,
	notices: readonly Notice[],
	options: VerdictOptions = {},
): SourceVerdict {
	const trust = options.trust ?? emptyTrustRegistry();
	const resolvedCoverage =
		typeof options.coverage === 'function'
			? options.coverage(subject)
			: (options.coverage ?? DEFAULT_COVERAGE);
	const aliasIris = new Set<string>();
	for (const alias of options.aliases?.get(subject) ?? []) {
		if (alias.kind !== 'same-work') continue;
		if (alias.from === subject) aliasIris.add(alias.to);
		else if (alias.to === subject) aliasIris.add(alias.from);
	}
	const relevant = notices
		.filter((n) => n.subject === subject || aliasIris.has(n.subject))
		.sort(chronological);
	if (relevant.length === 0) {
		return {
			subject,
			verdict: 'not-in-register',
			summary: 'No notices recorded for this source. That is not the same as verified.',
			notices: [],
			corroboration: { observations: 0, independent: 0, issuers: [] },
			trace: { considered: [] },
			coverage: resolvedCoverage,
		};
	}

	let concern: Notice | undefined;
	let correction: Notice | undefined;
	let factCheck: Notice | undefined;
	const retractions: Notice[] = [];
	const concerns: Notice[] = [];
	const reinstatements: Notice[] = [];
	/** Which reinstatement cleared a notice, keyed by the cleared notice id. */
	const clearedBy = new Map<string, string>();
	/** Which later notice of the same kind replaced a notice, keyed by the replaced notice id. */
	const supersededBy = new Map<string, string>();
	const lastIndex = (list: Notice[], issuerId: string): number => {
		for (let i = list.length - 1; i >= 0; i--) if (list[i]!.issuer.id === issuerId) return i;
		return -1;
	};

	for (const n of relevant) {
		switch (n.kind) {
			case 'retraction':
			case 'withdrawal':
				retractions.push(n);
				break;
			case 'reinstatement': {
				reinstatements.push(n);
				const links = new Set(n.reinstates ?? []);
				if (links.size > 0) {
					// An explicit link clears exactly what it names, across issuers.
					for (let i = retractions.length - 1; i >= 0; i--) {
						if (links.has(retractions[i]!.id)) {
							clearedBy.set(retractions[i]!.id, n.id);
							retractions.splice(i, 1);
						}
					}
					for (let i = concerns.length - 1; i >= 0; i--) {
						if (links.has(concerns[i]!.id)) {
							clearedBy.set(concerns[i]!.id, n.id);
							concerns.splice(i, 1);
						}
					}
				} else {
					// Absent a link, clear only the latest preceding notice from the same issuer.
					const r = lastIndex(retractions, n.issuer.id);
					if (r >= 0) {
						clearedBy.set(retractions[r]!.id, n.id);
						retractions.splice(r, 1);
					}
					const c = lastIndex(concerns, n.issuer.id);
					if (c >= 0) {
						clearedBy.set(concerns[c]!.id, n.id);
						concerns.splice(c, 1);
					}
				}
				break;
			}
			case 'expression-of-concern':
				concerns.push(n);
				break;
			case 'correction':
				if (correction) supersededBy.set(correction.id, n.id);
				correction = n;
				break;
			case 'fact-check':
				// The last fact check wins; a later mixed or true rating clears a negative one.
				if (factCheck) supersededBy.set(factCheck.id, n.id);
				factCheck = n;
				break;
		}
	}
	const factCheckNegative =
		factCheck && (factCheck.rating === 'false' || factCheck.rating === 'misleading')
			? factCheck
			: undefined;

	const rank = (n: Notice): number => TIER_WEIGHT[authorityOf(n, trust).tier];
	const strongest = (list: Notice[]): Notice | undefined =>
		list.reduce<Notice | undefined>((best, n) => {
			if (!best) return n;
			const diff = rank(n) - rank(best);
			if (diff !== 0) return diff > 0 ? n : best;
			if (n.date !== best.date) return n.date > best.date ? n : best;
			return n.id > best.id ? n : best;
		}, undefined);
	const retracted = strongest(retractions);
	concern = strongest(concerns);

	const latestReplacement = [...relevant].reverse().find((n) => n.replacement)?.replacement;
	const authority = (n: Notice) => authorityOf(n, trust);
	const outOfScope = relevant.some((n) => authority(n).outOfScope);
	const coverage: Coverage = { ...resolvedCoverage, outOfScope: outOfScope || resolvedCoverage.outOfScope };
	const viaAlias = relevant.find((n) => aliasIris.has(n.subject));
	const by = (n: Notice) => {
		const auth = authority(n);
		return auth.registered && auth.inScope ? (auth.displayName ?? n.issuer.kind) : 'an unverified source';
	};

	// A reinstatement that could not clear a retraction of equal weight is a
	// live disagreement, not a quiet win for either side.
	const contradictions = retracted
		? reinstatements.filter(
				(i) =>
					i.date >= retracted.date &&
					i.issuer.id !== retracted.issuer.id &&
					authority(i).tier === authority(retracted).tier &&
					authority(i).inScope,
			)
		: [];

	// Everything still standing is active, including both sides of a dispute.
	const active = new Set<string>([
		...retractions.map((n) => n.id),
		...concerns.map((n) => n.id),
		...(correction ? [correction.id] : []),
		...(factCheckNegative ? [factCheckNegative.id] : []),
		...contradictions.map((n) => n.id),
	]);
	const deciding = retracted ?? concern ?? factCheckNegative ?? correction;
	const considered: TraceEntry[] = relevant.map((n) => {
		const auth = authority(n);
		const cleared = clearedBy.get(n.id);
		const superseded = supersededBy.get(n.id);
		const effect: TraceEffect = cleared
			? 'cleared'
			: superseded
				? 'superseded'
				: active.has(n.id)
					? 'active'
					: 'recorded';
		return {
			noticeId: n.id,
			kind: n.kind,
			date: n.date,
			issuerId: n.issuer.id,
			effect,
			...(cleared ? { clearedBy: cleared } : {}),
			...(superseded ? { supersededBy: superseded } : {}),
			authority: { tier: auth.tier, registered: auth.registered, inScope: auth.inScope },
		};
	});
	const decidingAuthority = deciding ? authority(deciding) : undefined;
	const trace: VerdictTrace = {
		considered,
		...(viaAlias ? { alias: { from: subject, to: viaAlias.subject, kind: 'same-work' as const } } : {}),
		...(deciding && decidingAuthority
			? {
					active: {
						noticeId: deciding.id,
						tier: decidingAuthority.tier,
						inScope: decidingAuthority.inScope,
					},
				}
			: {}),
	};
	const base = {
		subject,
		notices: relevant,
		corroboration: corroborationOf(relevant),
		...(latestReplacement ? { citeInstead: latestReplacement } : {}),
		...(viaAlias ? { matchedViaAlias: { iri: viaAlias.subject, kind: 'same-work' as const } } : {}),
		...(outOfScope ? { outOfScope: true } : {}),
		trace,
		coverage,
	};

	if (retracted && contradictions.length > 0) {
		const evidenceLinks = [
			...new Set([retracted.evidenceUrl, ...contradictions.map((i) => i.evidenceUrl)]),
		];
		const first = contradictions[0]!;
		return {
			...base,
			verdict: 'caution',
			disputed: true,
			evidenceLinks,
			summary:
				`Disputed: ${by(retracted)} reports a ${retracted.kind} on ${retracted.date}, while ` +
				`${by(first)} reports a reinstatement on ${first.date}. Evidence: ${evidenceLinks.join(' ')}`,
		};
	}

	if (retracted) {
		const word = retracted.kind === 'withdrawal' ? 'Withdrawn' : 'Retracted';
		const reason = retracted.reason ? ` (${retracted.reason})` : '';
		const auth = authority(retracted);
		if (auth.tier === 'tier-1' && auth.inScope) {
			return {
				...base,
				verdict: 'do-not-cite',
				summary: `${word} on ${retracted.date} per ${by(retracted)}${reason}. Evidence: ${retracted.evidenceUrl}`,
			};
		}
		return {
			...base,
			verdict: 'caution',
			outOfScope: auth.outOfScope,
			summary: `Reported as ${word.toLowerCase()} by ${by(retracted)} on ${retracted.date}, not yet confirmed by a trusted publisher. Check ${retracted.evidenceUrl}`,
		};
	}

	const cautions: string[] = [];
	if (concern) cautions.push(`expression of concern on ${concern.date} per ${by(concern)}`);
	if (factCheckNegative) cautions.push(`rated "${factCheckNegative.rating}" by ${by(factCheckNegative)} on ${factCheckNegative.date}`);
	if (correction) cautions.push(`corrected on ${correction.date}${latestReplacement ? '; cite the corrected version' : ''}`);
	if (cautions.length > 0) {
		const text = cautions.join('; ');
		return { ...base, verdict: 'caution', summary: text.charAt(0).toUpperCase() + text.slice(1) + '.' };
	}

	return {
		...base,
		verdict: 'no-active-notice',
		summary: 'Earlier notices exist but none is currently in effect (for example, reinstated or rated true).',
	};
}

export function computeVerdicts(
	subjects: readonly string[],
	notices: readonly Notice[],
	options: VerdictOptions = {},
): SourceVerdict[] {
	return subjects.map((s) => computeVerdict(s, notices, options));
}
