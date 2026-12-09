import type { SourceIdentifier, SourceVerdict, TraceAuthority, TraceEffect } from './types.js';

/**
 * `recant explain` shows the reasoning behind one verdict: every notice that
 * was considered, which one decided it, which notices were cleared or
 * superseded, and the scope decision the local trust registry made. It is for
 * people checking Recant itself, not for agents: MCP keeps the short summary.
 */

const LABELS: Record<SourceVerdict['verdict'], string> = {
	'do-not-cite': 'DO NOT CITE',
	caution: 'CAUTION',
	'no-active-notice': 'NO ACTIVE NOTICE — history exists',
	'not-in-register': 'NO NOTICES — not verified',
};

const EFFECTS: Record<TraceEffect, string> = {
	active: 'active',
	cleared: 'cleared',
	superseded: 'superseded',
	recorded: 'on file',
};

export type ExplainedVerdict = SourceVerdict & { input: SourceIdentifier };

function scope(authority: TraceAuthority): string {
	const parts: string[] = [authority.tier];
	parts.push(authority.registered ? 'registered' : 'unregistered');
	parts.push(authority.inScope ? 'in scope' : 'out of scope');
	return parts.join(', ');
}

/** Human-readable explanation, oldest notice first. Deterministic for a given store and registry. */
export function formatExplain(verdict: ExplainedVerdict): string {
	const lines = [
		`SOURCE ${verdict.input.scheme}:${verdict.input.value}`,
		`SUBJECT ${verdict.subject}`,
		`VERDICT ${LABELS[verdict.verdict]}`,
		`SUMMARY ${verdict.summary}`,
	];
	if (verdict.citeInstead) lines.push(`CITE INSTEAD ${verdict.citeInstead}`);
	if (verdict.matchedViaAlias) {
		lines.push(`MATCHED VIA ${verdict.matchedViaAlias.kind} ${verdict.matchedViaAlias.iri}`);
	}
	const corroboration = verdict.corroboration;
	lines.push(
		`CORROBORATION ${corroboration.observations} observation(s), ` +
			`${corroboration.independent} independent source(s)`,
	);
	const coverage = verdict.coverage;
	lines.push(
		`COVERAGE sources=${coverage.sources.join(',') || 'none'} entity=${coverage.entityType} ` +
			`venue=${coverage.venueInCoverage ? 'covered' : 'not covered'}` +
			`${coverage.outOfScope ? ' outOfScope' : ''}` +
			`${coverage.lastSyncedAt ? ` lastSyncedAt=${coverage.lastSyncedAt}` : ''}`,
	);

	if (verdict.trace.considered.length === 0) {
		lines.push('TRACE no notices considered');
	} else {
		lines.push('TRACE');
	}
	for (const entry of verdict.trace.considered) {
		let detail = `${entry.date} ${entry.kind} ${EFFECTS[entry.effect]}`;
		if (entry.effect === 'cleared' && entry.clearedBy) {
			const clearing = verdict.trace.considered.find((e) => e.noticeId === entry.clearedBy);
			detail += ` by ${clearing ? `${clearing.kind} ${clearing.date}` : 'reinstatement'} ${entry.clearedBy}`;
		}
		if (entry.effect === 'superseded' && entry.supersededBy) {
			const replacing = verdict.trace.considered.find((e) => e.noticeId === entry.supersededBy);
			detail += ` by ${replacing ? `${replacing.kind} ${replacing.date}` : 'later notice'} ${entry.supersededBy}`;
		}
		lines.push(`  ${detail} [${scope(entry.authority)}] ${entry.noticeId}`);
	}
	if (verdict.trace.alias) {
		lines.push(`ALIAS ${verdict.trace.alias.kind} ${verdict.trace.alias.from} -> ${verdict.trace.alias.to}`);
	}
	const active = verdict.trace.active;
	lines.push(
		active
			? `ACTIVE AUTHORITY ${active.tier}${active.inScope ? ' (in scope)' : ' (out of scope)'} ${active.noticeId}`
			: 'ACTIVE AUTHORITY none',
	);
	return lines.join('\n');
}
