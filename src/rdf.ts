import { isSafeIri } from './identifiers.js';
import { createNotice, NoticeValidationError } from './notice.js';
import type { Notice } from './types.js';

/**
 * RDF mapping for notices. Uses schema.org and PROV-O where a term already
 * exists, and a small provisional Recant vocabulary for the rest.
 */
export const NS = {
	rdf: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
	schema: 'https://schema.org/',
	prov: 'http://www.w3.org/ns/prov#',
	recant: 'https://opendkg.org/ns/recant#',
} as const;

export interface Quad {
	subject: string;
	predicate: string;
	/** IRIs are bare; literals are written with RDF quotes, e.g. "\"retraction\"". */
	object: string;
}

export function literal(value: string): string {
	return JSON.stringify(value);
}

export function noticeToQuads(n: Notice): Quad[] {
	const s = n.id;
	const q = (predicate: string, object: string): Quad => ({ subject: s, predicate, object });
	const quads: Quad[] = [
		q(`${NS.rdf}type`, `${NS.recant}Notice`),
		q(`${NS.recant}about`, n.subject),
		q(`${NS.recant}kind`, literal(n.kind)),
		q(`${NS.schema}datePublished`, literal(n.date)),
		q(`${NS.prov}wasDerivedFrom`, n.evidenceUrl),
		q(`${NS.recant}issuerKind`, literal(n.issuer.kind)),
		q(`${NS.recant}issuerId`, literal(n.issuer.id)),
		q(`${NS.prov}generatedAtTime`, literal(n.recordedAt)),
	];
	if (n.noticeDoi) quads.push(q(`${NS.recant}noticeDoi`, literal(n.noticeDoi)));
	if (n.subjectIssn) quads.push(q(`${NS.recant}subjectIssn`, literal(n.subjectIssn)));
	if (n.reinstates?.length) quads.push(q(`${NS.recant}reinstates`, literal(JSON.stringify(n.reinstates))));
	if (n.issuer.name) quads.push(q(`${NS.schema}publisher`, literal(n.issuer.name)));
	if (n.reason) quads.push(q(`${NS.schema}description`, literal(n.reason)));
	if (n.rating) quads.push(q(`${NS.recant}rating`, literal(n.rating)));
	if (n.replacement) quads.push(q(`${NS.recant}replacement`, n.replacement));
	if (n.importSource) quads.push(q(`${NS.recant}importSource`, literal(n.importSource)));
	if (n.recordedBy) quads.push(q(`${NS.prov}wasAttributedTo`, literal(n.recordedBy)));
	for (const quad of quads) {
		if (!isSafeIri(quad.subject) || !isSafeIri(quad.predicate)) {
			throw new NoticeValidationError(`unsafe IRI in quad: ${quad.subject} ${quad.predicate}`);
		}
	}
	return quads;
}

/**
 * SPARQL that fetches every notice about the given subjects. Subjects are
 * embedded as <IRI> terms, so each one is checked first: a subject that could
 * break out of the IRI (spaces, <, >, quotes, braces) is rejected rather than
 * escaped, which rules out SPARQL injection from untrusted input.
 */
export function lookupSparql(subjects: readonly string[], limit = 1000): string {
	if (subjects.length === 0) throw new Error('lookupSparql needs at least one subject');
	for (const s of subjects) {
		if (!isSafeIri(s)) throw new Error(`refusing unsafe subject IRI: ${JSON.stringify(s)}`);
	}
	const values = subjects.map((s) => `<${s}>`).join(' ');
	const safeLimit = Math.max(1, Math.min(10_000, Math.floor(limit)));
	return `PREFIX schema: <${NS.schema}>
PREFIX prov: <${NS.prov}>
PREFIX recant: <${NS.recant}>
SELECT ?notice ?about ?kind ?date ?evidence ?issuerKind ?issuerId ?issuerName ?noticeDoi ?subjectIssn ?reinstates ?reason ?rating ?replacement ?importSource ?recordedBy ?recordedAt WHERE {
  VALUES ?about { ${values} }
  ?notice a recant:Notice ;
    recant:about ?about ;
    recant:kind ?kind ;
    schema:datePublished ?date ;
    prov:wasDerivedFrom ?evidence ;
    recant:issuerKind ?issuerKind ;
    recant:issuerId ?issuerId ;
    prov:generatedAtTime ?recordedAt .
  OPTIONAL { ?notice schema:publisher ?issuerName }
  OPTIONAL { ?notice recant:noticeDoi ?noticeDoi }
  OPTIONAL { ?notice recant:subjectIssn ?subjectIssn }
  OPTIONAL { ?notice recant:reinstates ?reinstates }
  OPTIONAL { ?notice schema:description ?reason }
  OPTIONAL { ?notice recant:rating ?rating }
  OPTIONAL { ?notice recant:replacement ?replacement }
  OPTIONAL { ?notice recant:importSource ?importSource }
  OPTIONAL { ?notice prov:wasAttributedTo ?recordedBy }
}
LIMIT ${safeLimit}`;
}

/** Normalise one SPARQL result term, whatever shape the node returns it in. */
export function termValue(term: unknown): string | undefined {
	if (term === null || term === undefined) return undefined;
	if (typeof term === 'object' && 'value' in (term as Record<string, unknown>)) {
		const v = (term as { value: unknown }).value;
		return typeof v === 'string' ? v : undefined;
	}
	if (typeof term !== 'string') return undefined;
	const literalMatch = /^"((?:[^"\\]|\\.)*)"(?:@[a-z-]+|\^\^<[^>]*>)?$/is.exec(term);
	if (literalMatch) {
		try {
			return JSON.parse(`"${literalMatch[1]}"`) as string;
		} catch {
			return literalMatch[1];
		}
	}
	if (term.startsWith('<') && term.endsWith('>')) return term.slice(1, -1);
	return term;
}

/** Reinstatement links travel as one JSON-array literal to keep one row per notice. */
function parseReinstates(value: string | undefined): string[] | undefined {
	if (!value) return undefined;
	try {
		const parsed = JSON.parse(value) as unknown;
		if (!Array.isArray(parsed)) return undefined;
		const ids = parsed.filter((x): x is string => typeof x === 'string');
		return ids.length > 0 ? ids : undefined;
	} catch {
		return undefined;
	}
}

/** Find the bindings array in the common SPARQL JSON response shapes. */export function extractBindings(result: unknown): Record<string, unknown>[] {
	const candidates: unknown[] = [];
	const r = result as Record<string, any> | null;
	if (Array.isArray(result)) candidates.push(result);
	if (r && typeof r === 'object') {
		candidates.push(r.bindings, r.results?.bindings, r.result?.bindings, r.result?.results?.bindings, r.data);
	}
	for (const c of candidates) {
		if (Array.isArray(c)) return c.filter((x): x is Record<string, unknown> => typeof x === 'object' && x !== null);
	}
	return [];
}

/**
 * Turn query rows back into notices. Rows come from other people's nodes, so
 * each one is re-validated, and its id is recomputed: a row whose stored id
 * does not match its own content is dropped as inconsistent.
 */
export function bindingsToNotices(result: unknown): { notices: Notice[]; rejected: number } {
	const notices = new Map<string, Notice>();
	let rejected = 0;
	for (const row of extractBindings(result)) {
		const get = (k: string) => termValue(row[k]);
		try {
			const issuerName = get('issuerName');
			const issuerId = get('issuerId');
			const noticeDoi = get('noticeDoi');
			const subjectIssn = get('subjectIssn');
			const reinstates = parseReinstates(get('reinstates'));
			const reason = get('reason');
			const rating = get('rating');
			const replacement = get('replacement');
			const importSource = get('importSource');
			const recordedBy = get('recordedBy');
			const notice = createNotice({
				subject: get('about') ?? '',
				kind: get('kind') ?? '',
				date: get('date') ?? '',
				evidenceUrl: get('evidence') ?? '',
				issuerKind: get('issuerKind') ?? '',
				issuerId: issuerId ?? '',
				recordedAt: get('recordedAt') ?? '',
				...(noticeDoi ? { noticeDoi } : {}),
				...(subjectIssn ? { subjectIssn } : {}),
				...(reinstates ? { reinstates } : {}),
				...(issuerName ? { issuerName } : {}),
				...(reason ? { reason } : {}),
				...(rating ? { rating } : {}),
				...(replacement ? { replacement } : {}),
				...(importSource ? { importSource } : {}),
				...(recordedBy ? { recordedBy } : {}),
			});
			if (notice.id !== get('notice') || !notice.recordedAt) {
				rejected++;
				continue;
			}
			if (!notices.has(notice.id)) notices.set(notice.id, notice);
		} catch {
			rejected++;
		}
	}
	return { notices: [...notices.values()], rejected };
}
