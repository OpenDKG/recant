import type { SourceIdentifier } from './types.js';

/**
 * Turn the many ways people write a source (DOI, doi.org link, arXiv id, PubMed
 * id, plain URL) into one canonical IRI, so that every notice about the same
 * source lands on the same subject in the register.
 */

const DOI_RE = /\b(10\.\d{4,9}\/[^\s"<>]+)/i;
const ARXIV_RE = /\barxiv:\s*([a-z-]+(?:\.[a-z]{2})?\/\d{7}|\d{4}\.\d{4,5})(v\d+)?/i;
const ARXIV_URL_RE = /arxiv\.org\/(?:abs|pdf)\/([a-z-]+(?:\.[a-z]{2})?\/\d{7}|\d{4}\.\d{4,5})(?:v\d+)?/i;
const PMID_RE = /\bpmid:?\s*(\d{1,9})\b/i;
const PUBMED_URL_RE = /pubmed\.ncbi\.nlm\.nih\.gov\/(\d{1,9})/i;

const TRACKING_PARAMS = /^(utm_[a-z]+|fbclid|gclid|mc_cid|mc_eid|ref|ref_src|igshid)$/i;

/** Characters that must not appear raw inside an IRI written into SPARQL or N-Quads. */
const IRI_UNSAFE = /[\u0000- <>"{}|\\^`]/g;

export function encodeIriUnsafe(value: string): string {
	return value.replace(IRI_UNSAFE, (ch) =>
		Array.from(new TextEncoder().encode(ch))
			.map((b) => `%${b.toString(16).toUpperCase().padStart(2, '0')}`)
			.join(''),
	);
}

/** True when the string is an http(s) or urn IRI that is safe to embed in SPARQL as <...>. */
export function isSafeIri(value: string): boolean {
	if (value.length === 0 || value.length > 2048) return false;
	if (!/^(https?:\/\/|urn:)/i.test(value)) return false;
	return !/[\u0000- <>"{}|\\^`]/.test(value);
}

function stripTrailingPunctuation(value: string): string {
	let out = value;
	// A DOI or URL quoted in prose often ends with punctuation that is not part of it.
	while (/[.,;:!?'\]]$/.test(out) || (out.endsWith(')') && !balanced(out))) {
		out = out.slice(0, -1);
	}
	return out;
}

function balanced(value: string): boolean {
	let depth = 0;
	for (const ch of value) {
		if (ch === '(') depth++;
		if (ch === ')') depth--;
	}
	return depth >= 0 && depth === 0;
}

export function doiIdentifier(raw: string): SourceIdentifier | null {
	const match = DOI_RE.exec(safeDecode(raw));
	if (!match?.[1]) return null;
	const value = stripTrailingPunctuation(match[1]).toLowerCase();
	return { scheme: 'doi', value, iri: `https://doi.org/${encodeIriUnsafe(value)}` };
}

export function arxivIdentifier(raw: string): SourceIdentifier | null {
	const match = ARXIV_URL_RE.exec(raw) ?? ARXIV_RE.exec(raw);
	if (!match?.[1]) return null;
	const value = match[1].toLowerCase();
	return { scheme: 'arxiv', value, iri: `https://arxiv.org/abs/${value}` };
}

export function pmidIdentifier(raw: string): SourceIdentifier | null {
	const match = PUBMED_URL_RE.exec(raw) ?? PMID_RE.exec(raw);
	if (!match?.[1]) return null;
	const value = String(Number(match[1]));
	return { scheme: 'pmid', value, iri: `https://pubmed.ncbi.nlm.nih.gov/${value}/` };
}

export function urlIdentifier(raw: string): SourceIdentifier | null {
	let url: URL;
	try {
		url = new URL(stripTrailingPunctuation(raw.trim()));
	} catch {
		return null;
	}
	if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
	url.protocol = 'https:';
	url.hostname = url.hostname.toLowerCase().replace(/^www\./, '');
	url.hash = '';
	url.username = '';
	url.password = '';
	if (url.port === '80' || url.port === '443') url.port = '';
	const kept = [...url.searchParams.entries()]
		.filter(([key]) => !TRACKING_PARAMS.test(key))
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
	url.search = '';
	for (const [key, value] of kept) url.searchParams.append(key, value);
	let iri = url.toString();
	if (url.pathname.length > 1 && url.pathname.endsWith('/') && kept.length === 0) {
		iri = iri.slice(0, -1);
	}
	iri = encodeIriUnsafe(iri);
	return isSafeIri(iri) ? { scheme: 'url', value: iri, iri } : null;
}

function safeDecode(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

/**
 * Parse one identifier the way a person would type it. Known scholarly
 * identifiers win over the generic URL form, so https://doi.org/10.1/x and
 * "doi:10.1/x" both resolve to the same DOI subject.
 */
export function parseIdentifier(input: string): SourceIdentifier | null {
	const raw = input.trim();
	if (raw.length === 0) return null;
	const isUrl = /^https?:\/\//i.test(raw);
	if (isUrl) {
		const host = safeHost(raw);
		if (host === 'doi.org' || host === 'dx.doi.org') return doiIdentifier(raw);
		if (host === 'arxiv.org') return arxivIdentifier(raw) ?? urlIdentifier(raw);
		if (host === 'pubmed.ncbi.nlm.nih.gov') return pmidIdentifier(raw) ?? urlIdentifier(raw);
		return urlIdentifier(raw);
	}
	return doiIdentifier(raw) ?? arxivIdentifier(raw) ?? pmidIdentifier(raw);
}

function safeHost(raw: string): string {
	try {
		return new URL(raw).hostname.toLowerCase().replace(/^www\./, '');
	} catch {
		return '';
	}
}

/**
 * Find every source identifier mentioned in free text (an agent's draft
 * answer, a reference list, a chat message). Duplicates are removed by IRI.
 */
export function extractIdentifiers(text: string): SourceIdentifier[] {
	const found = new Map<string, SourceIdentifier>();
	const add = (id: SourceIdentifier | null) => {
		if (id && !found.has(id.iri)) found.set(id.iri, id);
	};

	const urls = text.match(/https?:\/\/[^\s"<>]+/gi) ?? [];
	let rest = text;
	for (const url of urls) {
		add(parseIdentifier(url));
		rest = rest.replace(url, ' ');
	}
	for (const m of rest.matchAll(new RegExp(DOI_RE.source, 'gi'))) add(doiIdentifier(m[0]));
	for (const m of rest.matchAll(new RegExp(ARXIV_RE.source, 'gi'))) add(arxivIdentifier(m[0]));
	for (const m of rest.matchAll(new RegExp(PMID_RE.source, 'gi'))) add(pmidIdentifier(m[0]));
	return [...found.values()];
}
