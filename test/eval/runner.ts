import type { TrustRegistry } from '../../src/trust.js';
import type { Alias, Verdict } from '../../src/types.js';
import { computeVerdict } from '../../src/verdict.js';
import type { EvalCase } from './cases.js';

export interface EvalCaseResult {
	id: string;
	expected: Verdict;
	actual: Verdict;
	correct: boolean;
	disputed: boolean;
	matchedViaAlias: boolean;
	tags: string[];
}

export interface EvalReport {
	total: number;
	tp: number;
	fp: number;
	fn: number;
	tn: number;
	precision: number;
	recall: number;
	falsePositiveRate: number;
	results: EvalCaseResult[];
	mismatches: EvalCaseResult[];
}

function ratio(numerator: number, denominator: number, fallback: number): number {
	return denominator === 0 ? fallback : numerator / denominator;
}

export function runEval(cases: readonly EvalCase[], options: { trust?: TrustRegistry } = {}): EvalReport {
	const results: EvalCaseResult[] = cases.map((testCase) => {
		const aliases = new Map<string, Alias[]>();
		for (const alias of testCase.aliases) {
			for (const key of [alias.from, alias.to]) {
				const list = aliases.get(key) ?? [];
				list.push(alias);
				aliases.set(key, list);
			}
		}
		const verdict = computeVerdict(testCase.query, testCase.notices, {
			...(options.trust ? { trust: options.trust } : {}),
			aliases,
		});
		const disputed = verdict.disputed === true;
		const expectedDisputed = testCase.disputed === undefined ? undefined : testCase.disputed;
		const correct =
			verdict.verdict === testCase.expected && (expectedDisputed === undefined || disputed === expectedDisputed);
		return {
			id: testCase.id,
			expected: testCase.expected,
			actual: verdict.verdict,
			correct,
			disputed,
			matchedViaAlias: verdict.matchedViaAlias !== undefined,
			tags: testCase.tags,
		};
	});

	let tp = 0;
	let fp = 0;
	let fn = 0;
	let tn = 0;
	for (const result of results) {
		if (result.expected === 'not-in-register') {
			if (result.actual === 'not-in-register') tn++;
			else fp++;
		} else if (result.correct) {
			tp++;
		} else {
			fn++;
		}
	}
	return {
		total: results.length,
		tp,
		fp,
		fn,
		tn,
		precision: ratio(tp, tp + fp, 1),
		recall: ratio(tp, tp + fn, 1),
		falsePositiveRate: ratio(fp, fp + tn, 0),
		results,
		mismatches: results.filter((result) => !result.correct),
	};
}

export function formatEval(report: EvalReport): string {
	const lines = [
		`cases ${report.total}`,
		`tp ${report.tp} fp ${report.fp} fn ${report.fn} tn ${report.tn}`,
		`precision ${(report.precision * 100).toFixed(1)}%`,
		`recall ${(report.recall * 100).toFixed(1)}%`,
		`false positive rate ${(report.falsePositiveRate * 100).toFixed(1)}%`,
	];
	for (const mismatch of report.mismatches) {
		lines.push(`MISS ${mismatch.id}: expected ${mismatch.expected}, got ${mismatch.actual}`);
	}
	return lines.join('\n');
}

export function evalToCsv(report: EvalReport): string {
	const header = 'id,expected,actual,correct,disputed,matchedViaAlias,tags';
	const rows = report.results.map((result) =>
		[
			result.id,
			result.expected,
			result.actual,
			String(result.correct),
			String(result.disputed),
			String(result.matchedViaAlias),
			result.tags.join('|'),
		]
			.map((value) => (/[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value))
			.join(','),
	);
	return [header, ...rows].join('\n');
}
