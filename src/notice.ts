import { createHash } from 'node:crypto';
import { isSafeIri, parseIdentifier, urlIdentifier } from './identifiers.js';
import {
	FACT_CHECK_RATINGS,
	ISSUER_KINDS,
	NOTICE_KINDS,
	type FactCheckRating,
	type IssuerKind,
	type Notice,
	type NoticeKind,
} from './types.js';

export interface NoticeInput {
	/** Any form of identifier: DOI, doi.org link, arXiv id, PMID or URL. */
	subject: string;
	kind: string;
	date: string;
	evidenceUrl: string;
	/** DOI of the notice itself, when it has one. Defaults to a DOI evidenceUrl. */
	noticeDoi?: string;
	/** ISSN of the journal that published the work, used for trust scope. */
	subjectIssn?: string;
	issuerKind: string;
	/** Stable issuer id: importer:<source> or local:<machine-id>. */
	issuerId: string;
	issuerName?: string;
	reason?: string;
	rating?: string;
	replacement?: string;
	reinstates?: string[];
	importSource?: string;
	recordedBy?: string;
	recordedAt?: string;
}

export class NoticeValidationError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'NoticeValidationError';
	}
}

const MAX_REASON = 500;

function oneOf<T extends string>(value: string, allowed: readonly T[], field: string): T {
	const v = value.trim().toLowerCase() as T;
	if (!allowed.includes(v)) {
		throw new NoticeValidationError(`${field} must be one of: ${allowed.join(', ')} (got "${value}")`);
	}
	return v;
}

function isoDate(value: string): string {
	const trimmed = value.trim();
	if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed) || Number.isNaN(Date.parse(`${trimmed}T00:00:00Z`))) {
		throw new NoticeValidationError(`date must be YYYY-MM-DD (got "${value}")`);
	}
	return trimmed;
}

function canonical(value: string, field: string): string {
	const id = parseIdentifier(value);
	if (!id) throw new NoticeValidationError(`${field} is not a recognised DOI, arXiv id, PMID or URL: "${value}"`);
	return id.iri;
}

/** Plain text only: strip control characters and collapse whitespace. */
function cleanText(value: string | undefined, max: number): string | undefined {
	if (value === undefined) return undefined;
	const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
	if (cleaned.length === 0) return undefined;
	return cleaned.length > max ? `${cleaned.slice(0, max - 1)}…` : cleaned;
}

/**
 * The id is a hash of what makes an observation the same observation: subject,
 * kind, date, evidence and issuer. Two different issuers recording the same
 * retraction produce two observations, not a collision, so the authoritative
 * one cannot be suppressed by whoever writes first.
 */
export function noticeId(n: Pick<Notice, 'subject' | 'kind' | 'date' | 'evidenceUrl' | 'issuer'>): string {
	const digest = createHash('sha256')
		.update([n.subject, n.kind, n.date, n.evidenceUrl, n.issuer.id].join('\n'))
		.digest('hex')
		.slice(0, 32);
	return `urn:recant:notice:${digest}`;
}

/** Issuer ids are stable, printable, and free of whitespace so they can travel in RDF and JSON. */
export function isValidIssuerId(value: string): boolean {
	return /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,199}$/.test(value);
}

function canonicalDoi(value: string): string | undefined {
	const id = parseIdentifier(value);
	return id?.scheme === 'doi' ? id.value : undefined;
}

function canonicalIssn(value: string): string {
	const v = value.trim().toUpperCase();
	const match = /^(\d{4})-?(\d{3}[\dX])$/.exec(v);
	if (!match) throw new NoticeValidationError(`subjectIssn must look like 0140-6736 (got "${value}")`);
	return `${match[1]}-${match[2]}`;
}

const NOTICE_ID_RE = /^urn:recant:notice:[0-9a-f]{32}$/;

function cleanNoticeIds(value: string[] | undefined): string[] | undefined {
	if (value === undefined) return undefined;
	if (value.length === 0) return undefined;
	if (value.length > 100) throw new NoticeValidationError('reinstates can name at most 100 notices');
	const ids = value.map((raw) => {
		const id = raw.trim().toLowerCase();
		if (!NOTICE_ID_RE.test(id)) throw new NoticeValidationError(`reinstates must be notice ids (got "${raw}")`);
		return id;
	});
	return [...new Set(ids)];
}

/**
 * The event is the underlying fact, independent of who reported it and where
 * they read it. Retraction Watch reports a notice with a PubMed evidence URL
 * and Crossref reports the same notice with a DOI evidence URL; both carry the
 * notice's own DOI, so they collapse into one event. When there is no notice
 * DOI, the date is the fallback.
 *
 * evidenceUrl is deliberately not part of the event: it is an attribute of the
 * observation, not of the fact.
 */
export function eventKey(
	n: Pick<Notice, 'subject' | 'kind' | 'date' | 'evidenceUrl'> & { noticeDoi?: string },
): string {
	const noticeDoi = n.noticeDoi ?? canonicalDoi(n.evidenceUrl);
	return [n.subject, n.kind, noticeDoi ?? n.date].join('\n');
}

export function createNotice(input: NoticeInput, now: () => Date = () => new Date()): Notice {
	const subject = canonical(input.subject, 'subject');
	const kind = oneOf<NoticeKind>(input.kind, NOTICE_KINDS, 'kind');
	const date = isoDate(input.date);
	const evidenceIri =
		parseIdentifier(input.evidenceUrl)?.iri ?? urlIdentifier(input.evidenceUrl)?.iri;
	if (!evidenceIri || !isSafeIri(evidenceIri)) {
		throw new NoticeValidationError('evidenceUrl must link to the official notice (URL or DOI)');
	}
	const issuerKind = oneOf<IssuerKind>(input.issuerKind, ISSUER_KINDS, 'issuerKind');
	const issuerId = input.issuerId?.trim();
	if (!issuerId || !isValidIssuerId(issuerId)) {
		throw new NoticeValidationError(
			'issuerId must be a stable identifier such as "importer:retraction-watch" or "local:<uuid>"',
		);
	}
	let noticeDoi: string | undefined;
	if (input.noticeDoi !== undefined) {
		noticeDoi = canonicalDoi(input.noticeDoi);
		if (!noticeDoi) throw new NoticeValidationError(`noticeDoi must be a DOI (got "${input.noticeDoi}")`);
	} else {
		noticeDoi = canonicalDoi(input.evidenceUrl);
	}
	const subjectIssn = input.subjectIssn ? canonicalIssn(input.subjectIssn) : undefined;

	let rating: FactCheckRating | undefined;
	if (kind === 'fact-check') {
		if (!input.rating) throw new NoticeValidationError('fact-check notices need a rating');
		rating = oneOf<FactCheckRating>(input.rating, FACT_CHECK_RATINGS, 'rating');
	} else if (input.rating) {
		throw new NoticeValidationError('rating only applies to fact-check notices');
	}

	const issuer = { kind: issuerKind, id: issuerId };
	const base = {
		subject,
		kind,
		date,
		evidenceUrl: evidenceIri,
		...(noticeDoi ? { noticeDoi } : {}),
		...(subjectIssn ? { subjectIssn } : {}),
	};
	const notice: Notice = {
		id: noticeId({ ...base, issuer }),
		...base,
		issuer,
		recordedAt: input.recordedAt ?? now().toISOString(),
	};
	const issuerName = cleanText(input.issuerName, 200);
	if (issuerName) notice.issuer.name = issuerName;
	const reason = cleanText(input.reason, MAX_REASON);
	if (reason) notice.reason = reason;
	if (rating) notice.rating = rating;
	if (input.replacement) notice.replacement = canonical(input.replacement, 'replacement');
	const reinstates = cleanNoticeIds(input.reinstates);
	if (reinstates) notice.reinstates = reinstates;
	const importSource = cleanText(input.importSource, 100);
	if (importSource) notice.importSource = importSource;
	const recordedBy = cleanText(input.recordedBy, 200);
	if (recordedBy) notice.recordedBy = recordedBy;
	return notice;
}
