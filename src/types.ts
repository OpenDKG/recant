/**
 * Core data model for Recant.
 *
 * A Notice is a single, dated statement that something happened to a source:
 * it was retracted, corrected, flagged with an expression of concern, withdrawn,
 * reinstated, or rated by a fact-checker. Notices are append-only: a later
 * notice (for example a reinstatement) changes the verdict, it never edits or
 * deletes an earlier one.
 */

import type { TrustTier } from './trust.js';

export const NOTICE_KINDS = [
	'retraction',
	'correction',
	'expression-of-concern',
	'withdrawal',
	'reinstatement',
	'fact-check',
] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

/** Who issued the underlying notice (not who recorded it in Recant). */
export const ISSUER_KINDS = [
	'publisher',
	'journal',
	'author',
	'fact-checker',
	'registry-import',
	'community',
] as const;
export type IssuerKind = (typeof ISSUER_KINDS)[number];

export const FACT_CHECK_RATINGS = ['false', 'misleading', 'mixed', 'true'] as const;
export type FactCheckRating = (typeof FACT_CHECK_RATINGS)[number];

export type IdentifierScheme = 'doi' | 'arxiv' | 'pmid' | 'url';

export interface SourceIdentifier {
	scheme: IdentifierScheme;
	/** Normalised value, e.g. a lower-case DOI or a bare arXiv id. */
	value: string;
	/** Canonical IRI used as the subject in the register. */
	iri: string;
}

/**
 * Typed links between identifiers for the same work. Only `same-work` expands
 * at lookup in v0.1.1; the other kinds are stored so the relation is not lost.
 */
export const ALIAS_KINDS = ['same-work', 'preprint-of', 'version-of'] as const;
export type AliasKind = (typeof ALIAS_KINDS)[number];

export interface Alias {
	/** Canonical IRI the link starts at. */
	from: string;
	/** Canonical IRI it points to. */
	to: string;
	kind: AliasKind;
	/** Importer or writer that supplied the link. */
	source?: string;
}

export interface Notice {
	/** Deterministic id: the same observation recorded twice gets the same id. */
	id: string;
	/** Canonical IRI of the source the notice is about. */
	subject: string;
	kind: NoticeKind;
	/** Date the notice took effect, YYYY-MM-DD. */
	date: string;
	/** Where anyone can read the official notice (retraction DOI, publisher page, fact-check article). */
	evidenceUrl: string;
	/** DOI of the notice itself, when it has one (Retraction Watch RetractionDOI). */
	noticeDoi?: string;
	/** ISSN of the journal that published the work, when known. Used for trust scope. */
	subjectIssn?: string;
	/** Who issued the notice, and their stable registry id. */
	issuer: { kind: IssuerKind; id: string; name?: string };
	/** Short plain-text reason, e.g. "image duplication". Local-only: never sent over MCP. */
	reason?: string;
	/** Only for fact-check notices. */
	rating?: FactCheckRating;
	/** Canonical IRI of the corrected or replacing version, when there is one. */
	replacement?: string;
	/** Notice ids this reinstatement explicitly clears. */
	reinstates?: string[];
	/** Bulk import this notice came from, e.g. "retraction-watch". */
	importSource?: string;
	/** Agent or user that recorded the notice in Recant. */
	recordedBy?: string;
	/** ISO timestamp of when it was recorded in Recant. */
	recordedAt: string;
}

export type Verdict = 'do-not-cite' | 'caution' | 'no-active-notice' | 'not-in-register';

/**
 * The only reason vocabulary that may reach an agent. Free-text reasons stay
 * in the local store for humans and are never serialised into MCP output.
 */
export const REASON_CODES = [
	'retraction',
	'correction',
	'expression-of-concern',
	'withdrawal',
	'reinstatement',
	'fact-check-false',
	'fact-check-misleading',
	'fact-check-mixed',
	'fact-check-true',
	'other',
] as const;
export type ReasonCode = (typeof REASON_CODES)[number];

/**
 * How many source records back a set of notices, and how many of them are
 * independent. Retraction Watch and Crossref carry the same underlying
 * retraction data, so they count as one source family.
 */
export interface Corroboration {
	/** Number of observation records. */
	observations: number;
	/** Number of independent source families. */
	independent: number;
	/** Issuer ids that contributed an observation, sorted. */
	issuers: string[];
}

/** One upstream source and the last time this installation synced it. */
export interface CoverageSource {
	source: string;
	lastSyncedAt?: string;
	/** The source's own cursor, e.g. an ISO day or a file mtime:size. */
	cursor?: string;
}

/** What the register actually covers for this verdict, so "no notices" is not read as "checked clean". */
export interface Coverage {
	/** Backend plus the import sources that contributed to this subject. */
	sources: string[];
	/** Per-source freshness from the sync state, when a sync state is available. */
	sourceSync?: CoverageSource[];
	/** ISO timestamp of the last local write, when the backend can report it. */
	lastSyncedAt?: string;
	entityType: 'paper' | 'other';
	/** The identifier is a scholarly kind the register covers (DOI/PMID/arXiv). */
	venueInCoverage: boolean;
	/** A claimed authority for this notice was outside its registered scope. */
	outOfScope: boolean;
}

/** Why a considered notice did, or did not, change the verdict. */
export const TRACE_EFFECTS = ['active', 'cleared', 'superseded', 'recorded'] as const;
export type TraceEffect = (typeof TRACE_EFFECTS)[number];

/** The scope decision the local trust registry made for one notice. */
export interface TraceAuthority {
	tier: TrustTier;
	registered: boolean;
	inScope: boolean;
}

export interface TraceEntry {
	noticeId: string;
	kind: NoticeKind;
	date: string;
	issuerId: string;
	effect: TraceEffect;
	/** The reinstatement that cleared this notice, when `effect` is `cleared`. */
	clearedBy?: string;
	/** The later notice of the same kind that replaced this one, when `superseded`. */
	supersededBy?: string;
	authority: TraceAuthority;
}

/** How a verdict was reached, for `recant explain`. */
export interface VerdictTrace {
	/** Every notice considered, oldest first. */
	considered: TraceEntry[];
	/** Set when the subject reached a notice through a `same-work` alias. */
	alias?: { from: string; to: string; kind: AliasKind };
	/** The notice that decides the verdict, with the authority it carried. */
	active?: { noticeId: string; tier: TrustTier; inScope: boolean };
}

export interface SourceVerdict {
	subject: string;
	verdict: Verdict;
	/** One-line, plain-English explanation an agent can pass on to a person. */
	summary: string;
	/** Corrected or replacing version to cite instead, if known. */
	citeInstead?: string;
	/** Every notice considered, oldest first, so the reasoning can be checked. */
	notices: Notice[];
	/** How many independent source records agree. */
	corroboration: Corroboration;
	/** The notice was found through an identifier alias rather than the exact subject. */
	matchedViaAlias?: { iri: string; kind: AliasKind };
	/** Active notices at the same weight disagree. */
	disputed?: boolean;
	/** Evidence for every notice in a dispute. */
	evidenceLinks?: string[];
	/** A claimed authority was found but it is not registered for this subject. */
	outOfScope?: boolean;
	/** Step-by-step reasoning behind the verdict. */
	trace: VerdictTrace;
	/** What the register covers for this verdict. */
	coverage: Coverage;
}
