import type { NoticeInput } from '../../src/notice.js';
import type { EvalCaseInput } from './cases.js';

/**
 * A small synthetic gold set for the harness itself. It covers every verdict
 * path, a mixed-tier retraction, a disputed pair and a same-work alias. The
 * real 500 + 500 + 50 set is data, not a code change: add cases in this shape.
 */
function notice(over: Partial<NoticeInput> & Pick<NoticeInput, 'subject' | 'evidenceUrl'>): NoticeInput {
	return {
		kind: 'retraction',
		date: '2024-01-10',
		issuerKind: 'publisher',
		issuerId: 'issuer:press',
		recordedAt: '2024-02-01T00:00:00.000Z',
		...over,
	};
}

export const syntheticCases: EvalCaseInput[] = [
	{
		id: 'publisher-retraction',
		query: '10.5555/eval.retract',
		expected: 'do-not-cite',
		notices: [notice({ subject: '10.5555/eval.retract', evidenceUrl: 'https://doi.org/10.5555/eval.retract.notice' })],
		tags: ['retraction', 'authoritative'],
	},
	{
		id: 'community-retraction',
		query: '10.5555/eval.community',
		expected: 'caution',
		notices: [
			notice({
				subject: '10.5555/eval.community',
				evidenceUrl: 'https://example.com/community',
				issuerKind: 'community',
				issuerId: 'community:anon',
			}),
		],
		tags: ['retraction', 'unverified'],
	},
	{
		id: 'correction',
		query: '10.5555/eval.correction',
		expected: 'caution',
		notices: [
			notice({
				subject: '10.5555/eval.correction',
				evidenceUrl: 'https://example.com/correction',
				kind: 'correction',
				issuerKind: 'journal',
				issuerId: 'issuer:journal',
			}),
		],
		tags: ['correction'],
	},
	{
		id: 'expression-of-concern',
		query: '10.5555/eval.eoc',
		expected: 'caution',
		notices: [
			notice({
				subject: '10.5555/eval.eoc',
				evidenceUrl: 'https://example.com/eoc',
				kind: 'expression-of-concern',
				issuerKind: 'journal',
				issuerId: 'issuer:journal',
			}),
		],
		tags: ['eoc'],
	},
	{
		id: 'reinstated',
		query: '10.5555/eval.reinstated',
		expected: 'no-active-notice',
		notices: [
			notice({ subject: '10.5555/eval.reinstated', evidenceUrl: 'https://doi.org/10.5555/eval.reinstated.retract' }),
			notice({
				subject: '10.5555/eval.reinstated',
				evidenceUrl: 'https://doi.org/10.5555/eval.reinstated.reinstate',
				kind: 'reinstatement',
				date: '2024-06-01',
			}),
		],
		tags: ['reinstatement'],
	},
	{
		id: 'two-retractions-one-reinstatement',
		query: '10.5555/eval.two',
		expected: 'do-not-cite',
		notices: [
			notice({ subject: '10.5555/eval.two', evidenceUrl: 'https://doi.org/10.5555/eval.two.2010', date: '2010-01-01' }),
			notice({ subject: '10.5555/eval.two', evidenceUrl: 'https://doi.org/10.5555/eval.two.2015', date: '2015-01-01' }),
			notice({
				subject: '10.5555/eval.two',
				evidenceUrl: 'https://doi.org/10.5555/eval.two.reinstate',
				kind: 'reinstatement',
				date: '2016-01-01',
			}),
		],
		tags: ['reinstatement', 'history'],
	},
	{
		id: 'mixed-tier',
		query: '10.5555/eval.mixed',
		expected: 'do-not-cite',
		notices: [
			notice({ subject: '10.5555/eval.mixed', evidenceUrl: 'https://doi.org/10.5555/eval.mixed.2020', date: '2020-01-01' }),
			notice({
				subject: '10.5555/eval.mixed',
				evidenceUrl: 'https://example.com/later-community',
				date: '2024-01-01',
				issuerKind: 'community',
				issuerId: 'community:anon',
			}),
		],
		tags: ['ordering', 'tier'],
	},
	{
		id: 'disputed',
		query: '10.5555/eval.disputed',
		expected: 'caution',
		disputed: true,
		notices: [
			notice({ subject: '10.5555/eval.disputed', evidenceUrl: 'https://doi.org/10.5555/eval.disputed.retract' }),
			notice({
				subject: '10.5555/eval.disputed',
				evidenceUrl: 'https://doi.org/10.5555/eval.disputed.reinstate',
				kind: 'reinstatement',
				issuerId: 'issuer:press-b',
			}),
		],
		tags: ['disputed', 'conflict'],
	},
	{
		id: 'alias',
		query: 'https://pubmed.ncbi.nlm.nih.gov/900/',
		expected: 'do-not-cite',
		notices: [notice({ subject: 'https://doi.org/10.5555/eval.alias', evidenceUrl: 'https://doi.org/10.5555/eval.alias.notice' })],
		aliases: [
			{
				from: 'https://doi.org/10.5555/eval.alias',
				to: 'https://pubmed.ncbi.nlm.nih.gov/900/',
				kind: 'same-work',
				source: 'eval',
			},
		],
		tags: ['alias'],
	},
	{
		id: 'control',
		query: '10.5555/eval.clean',
		expected: 'not-in-register',
		notices: [],
		tags: ['control'],
	},
	{
		id: 'fact-check',
		query: 'https://example.com/claim',
		expected: 'caution',
		notices: [
			notice({
				subject: 'https://example.com/claim',
				evidenceUrl: 'https://example.com/factcheck',
				kind: 'fact-check',
				rating: 'false',
				issuerKind: 'fact-checker',
				issuerId: 'issuer:factcheck',
			}),
		],
		tags: ['fact-check'],
	},
	{
		id: 'correction-replacement',
		query: '10.5555/eval.replacement',
		expected: 'caution',
		notices: [
			notice({
				subject: '10.5555/eval.replacement',
				evidenceUrl: 'https://example.com/correction',
				kind: 'correction',
				issuerKind: 'journal',
				issuerId: 'issuer:journal',
				replacement: '10.5555/eval.replacement.v2',
			}),
		],
		tags: ['correction', 'replacement'],
	},
];
