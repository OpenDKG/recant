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
	issuerKind: string;
	issuerName?: string;
	reason?: string;
	rating?: string;
	replacement?: string;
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
 * The id is a hash of what makes a notice the same notice: subject, kind, date
 * and evidence. Two people recording the same retraction produce one id, which
 * is how duplicates collapse instead of piling up.
 */
export function noticeId(n: Pick<Notice, 'subject' | 'kind' | 'date' | 'evidenceUrl'>): string {
	const digest = createHash('sha256')
		.update([n.subject, n.kind, n.date, n.evidenceUrl].join('\n'))
		.digest('hex')
		.slice(0, 32);
	return `urn:recant:notice:${digest}`;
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

	let rating: FactCheckRating | undefined;
	if (kind === 'fact-check') {
		if (!input.rating) throw new NoticeValidationError('fact-check notices need a rating');
		rating = oneOf<FactCheckRating>(input.rating, FACT_CHECK_RATINGS, 'rating');
	} else if (input.rating) {
		throw new NoticeValidationError('rating only applies to fact-check notices');
	}

	const base = { subject, kind, date, evidenceUrl: evidenceIri };
	const notice: Notice = {
		id: noticeId(base),
		...base,
		issuer: { kind: issuerKind },
		recordedAt: input.recordedAt ?? now().toISOString(),
	};
	const issuerName = cleanText(input.issuerName, 200);
	if (issuerName) notice.issuer.name = issuerName;
	const reason = cleanText(input.reason, MAX_REASON);
	if (reason) notice.reason = reason;
	if (rating) notice.rating = rating;
	if (input.replacement) notice.replacement = canonical(input.replacement, 'replacement');
	const importSource = cleanText(input.importSource, 100);
	if (importSource) notice.importSource = importSource;
	const recordedBy = cleanText(input.recordedBy, 200);
	if (recordedBy) notice.recordedBy = recordedBy;
	return notice;
}
