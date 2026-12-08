import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractIdentifiers, isSafeIri, parseIdentifier } from '../src/identifiers.js';

test('DOI forms all resolve to one lower-case doi.org IRI', () => {
	const forms = [
		'10.5555/ABC.123',
		'doi:10.5555/abc.123',
		'https://doi.org/10.5555/abc.123',
		'https://dx.doi.org/10.5555/ABC.123',
		'http://doi.org/10.5555%2Fabc.123',
	];
	for (const f of forms) {
		assert.equal(parseIdentifier(f)?.iri, 'https://doi.org/10.5555/abc.123', f);
	}
});

test('trailing prose punctuation is not part of a DOI', () => {
	assert.equal(parseIdentifier('see 10.5555/abc.123.')?.value, '10.5555/abc.123');
	assert.equal(parseIdentifier('(10.5555/abc(1)23),')?.value, '10.5555/abc(1)23');
});

test('arXiv ids drop the version and pdf suffix', () => {
	assert.equal(parseIdentifier('arXiv:2101.01234v3')?.iri, 'https://arxiv.org/abs/2101.01234');
	assert.equal(parseIdentifier('https://arxiv.org/pdf/2101.01234v2')?.iri, 'https://arxiv.org/abs/2101.01234');
	assert.equal(parseIdentifier('arxiv:hep-th/9901001')?.iri, 'https://arxiv.org/abs/hep-th/9901001');
});

test('PubMed ids from text and URLs', () => {
	assert.equal(parseIdentifier('PMID: 00123456')?.iri, 'https://pubmed.ncbi.nlm.nih.gov/123456/');
	assert.equal(parseIdentifier('https://pubmed.ncbi.nlm.nih.gov/123456/')?.iri, 'https://pubmed.ncbi.nlm.nih.gov/123456/');
});

test('URLs are canonicalised: https, no www, no tracking params, no fragment, sorted query', () => {
	assert.equal(
		parseIdentifier('http://WWW.Example.com/news/story/?utm_source=x&b=2&a=1#top')?.iri,
		'https://example.com/news/story/?a=1&b=2',
	);
	assert.equal(parseIdentifier('https://example.com/news/story/')?.iri, 'https://example.com/news/story');
	assert.equal(parseIdentifier('https://example.com/')?.iri, 'https://example.com/');
});

test('non-http schemes and junk are rejected', () => {
	assert.equal(parseIdentifier('javascript:alert(1)'), null);
	assert.equal(parseIdentifier('ftp://example.com/x'), null);
	assert.equal(parseIdentifier('hello world'), null);
});

test('extractIdentifiers finds every source in a draft answer once', () => {
	const text = `As shown in 10.5555/abc.123 and https://doi.org/10.5555/ABC.123, plus arXiv:2101.01234
	and PMID 999, see https://example.com/report?utm_campaign=z.`;
	const iris = extractIdentifiers(text).map((i) => i.iri).sort();
	assert.deepEqual(iris, [
		'https://arxiv.org/abs/2101.01234',
		'https://doi.org/10.5555/abc.123',
		'https://example.com/report',
		'https://pubmed.ncbi.nlm.nih.gov/999/',
	]);
});

test('IRIs that could break out of SPARQL are encoded or rejected', () => {
	const id = parseIdentifier('10.5555/a>b{c}');
	assert.ok(id);
	assert.ok(isSafeIri(id.iri), id.iri);
	assert.equal(isSafeIri('https://x.org/a> } DROP ALL; <'), false);
	assert.equal(isSafeIri('mailto:x@y'), false);
});
