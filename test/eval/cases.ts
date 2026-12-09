import { parseIdentifier } from '../../src/identifiers.js';
import { createNotice, type NoticeInput } from '../../src/notice.js';
import { normaliseAlias } from '../../src/register.js';
import type { Alias, Notice, Verdict } from '../../src/types.js';

/**
 * A gold-set case is one query, the observations available to the register,
 * and the verdict a curator expects. The format is intentionally JSON so the
 * real 500 retraction + 500 control + 50 adversarial set can be dropped in
 * without changing the runner.
 */
export interface EvalCaseInput {
	id: string;
	query: string;
	expected: Verdict;
	notices: NoticeInput[];
	aliases?: Alias[];
	/** Expected disputed flag; omit when the case does not care. */
	disputed?: boolean;
	tags?: string[];
}

export interface EvalCase {
	id: string;
	query: string;
	expected: Verdict;
	notices: Notice[];
	aliases: Alias[];
	disputed?: boolean;
	tags: string[];
}

const VERDICTS: readonly Verdict[] = ['do-not-cite', 'caution', 'no-active-notice', 'not-in-register'];

export function parseEvalCases(input: unknown): EvalCase[] {
	if (!Array.isArray(input)) throw new Error('eval cases must be an array');
	return input.map((raw, index) => {
		if (!raw || typeof raw !== 'object') throw new Error(`eval case ${index + 1} is not an object`);
		const value = raw as Partial<EvalCaseInput>;
		if (typeof value.id !== 'string' || value.id.length === 0) {
			throw new Error(`eval case ${index + 1} has no id`);
		}
		if (typeof value.query !== 'string' || value.query.length === 0) {
			throw new Error(`eval case "${value.id}" has no query`);
		}
		if (!value.expected || !VERDICTS.includes(value.expected)) {
			throw new Error(`eval case "${value.id}" has an invalid expected verdict`);
		}
		if (!Array.isArray(value.notices)) throw new Error(`eval case "${value.id}" has no notices array`);
		const aliases = (value.aliases ?? []).map((alias) => {
			const normalized = normaliseAlias(alias);
			if (!normalized) throw new Error(`eval case "${value.id}" has an invalid alias`);
			return normalized;
		});
		return {
			id: value.id,
			query: parseIdentifier(value.query)?.iri ?? value.query,
			expected: value.expected,
			notices: value.notices.map((notice) => createNotice(notice)),
			aliases,
			...(value.disputed !== undefined ? { disputed: value.disputed } : {}),
			tags: Array.isArray(value.tags) ? value.tags : [],
		};
	});
}
