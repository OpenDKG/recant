#!/usr/bin/env node
import { createReadStream } from 'node:fs';
import { parseArgs } from 'node:util';
import { checkSources, formatCheck } from './check.js';
import { registerFromEnv, trustFromEnv, trustPathFromEnv } from './config.js';
import { formatDoctor, runDoctor } from './doctor.js';
import { formatExplain } from './explain.js';
import { resolveIssuerId } from './identity.js';
import { importRetractionWatchStream } from './importers/retraction-watch.js';
import { serveStdio } from './mcp.js';
import { createNotice, NoticeValidationError } from './notice.js';
import { authorityOf, TrustStore } from './trust.js';
import type { Alias } from './types.js';

const HELP = `recant: check sources against a shared register of retractions and corrections

Usage:
  recant check [--json] <text or identifiers...>   (or pipe text on stdin)
  recant explain <identifier> [--json]              (show how a verdict was reached)
  recant add --subject <id> --kind <kind> --date YYYY-MM-DD --evidence <url>
             --issuer <issuer-kind> [--issuer-id <id>] [--issuer-name <name>]
             [--issn <issn>] [--reason <text>]
             [--rating <rating>] [--replacement <id>] [--by <recorder>]
  recant trust add <issuerId> --tier <tier> [--scope <scope>...] [--name <name>]
  recant trust list [--json]
  recant doctor [--json]                            (check local formats and counts)
  recant import retraction-watch <file.csv> [--limit N] [--dry-run]
  recant mcp                                        (MCP server on stdio)

Kinds:    retraction, correction, expression-of-concern, withdrawal, reinstatement, fact-check
Issuers:  publisher, journal, author, fact-checker, registry-import, community
Tiers:    tier-0, tier-1, tier-2, tier-3
Scopes:   global, doi:<prefix>, issn:<issn>
Ratings:  false, misleading, mixed, true   (fact-check only)

Backend is chosen with RECANT_BACKEND=local|dkg. See README.md for DKG settings.`;

async function readStdin(): Promise<string> {
	if (process.stdin.isTTY) return '';
	const chunks: Buffer[] = [];
	for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
	return Buffer.concat(chunks).toString('utf8');
}

async function main(argv: string[]): Promise<number> {
	const [command, ...rest] = argv;
	if (!command || command === 'help' || command === '--help' || command === '-h') {
		console.log(HELP);
		return 0;
	}

	if (command === 'mcp') {
		serveStdio(registerFromEnv(), { trust: await trustFromEnv() });
		return -1; // keep running
	}

	if (command === 'doctor') {
		const { values } = parseArgs({
			args: rest,
			options: { json: { type: 'boolean', default: false } },
		});
		const report = await runDoctor();
		console.log(values.json ? JSON.stringify(report, null, 2) : formatDoctor(report));
		return report.ok ? 0 : 1;
	}

	if (command === 'trust') {
		const [sub, ...trustArgs] = rest;
		if (sub === 'list') {
			const { values } = parseArgs({ args: trustArgs, options: { json: { type: 'boolean', default: false } } });
			const entries = await new TrustStore(trustPathFromEnv()).list();
			if (values.json) {
				console.log(JSON.stringify(entries, null, 2));
			} else if (entries.length === 0) {
				console.log('No trusted issuers. Every issuer is unverified until you add it.');
			} else {
				console.log(entries.map((e) => `${e.issuerId}\t${e.tier}\t${e.scopes.join(',')}${e.name ? `\t${e.name}` : ''}`).join('\n'));
			}
			return 0;
		}
		if (sub === 'add') {
			const { values, positionals } = parseArgs({
				args: trustArgs,
				options: {
					tier: { type: 'string' },
					scope: { type: 'string', multiple: true, default: [] },
					name: { type: 'string' },
				},
				allowPositionals: true,
			});
			const issuerId = positionals[0];
			if (!issuerId || !values.tier) {
				console.error('Usage: recant trust add <issuerId> --tier <tier> [--scope <scope>...] [--name <name>]');
				return 2;
			}
			const entry = await new TrustStore(trustPathFromEnv()).add({
				issuerId,
				tier: values.tier as never,
				scopes: values.scope,
				...(values.name ? { name: values.name } : {}),
			});
			console.log(JSON.stringify(entry, null, 2));
			return 0;
		}
		console.error('Usage: recant trust add <issuerId> --tier <tier> [--scope <scope>...]\n       recant trust list [--json]');
		return 2;
	}

	if (command === 'check') {
		const { values, positionals } = parseArgs({
			args: rest,
			options: { json: { type: 'boolean', default: false } },
			allowPositionals: true,
		});
		const stdin = positionals.length === 0 ? await readStdin() : '';
		const text = [...positionals, stdin].join(' ').trim();
		if (!text) {
			console.error('Nothing to check. Pass identifiers or pipe text in.');
			return 2;
		}
		const result = await checkSources(registerFromEnv(), { text }, { trust: await trustFromEnv() });
		console.log(values.json ? JSON.stringify(result, null, 2) : formatCheck(result));
		return result.results.some((r) => r.verdict === 'do-not-cite') ? 1 : 0;
	}

	if (command === 'explain') {
		const { values, positionals } = parseArgs({
			args: rest,
			options: { json: { type: 'boolean', default: false } },
			allowPositionals: true,
		});
		const raw = positionals[0];
		if (!raw) {
			console.error('Usage: recant explain <identifier> [--json]');
			return 2;
		}
		const result = await checkSources(registerFromEnv(), { identifiers: [raw] }, { trust: await trustFromEnv() });
		const explained = result.results[0];
		if (!explained) {
			console.error(`Could not read "${raw}" as a DOI, arXiv id, PubMed id or URL.`);
			return 2;
		}
		console.log(values.json ? JSON.stringify(explained, null, 2) : formatExplain(explained));
		return 0;
	}

	if (command === 'add') {
		const { values } = parseArgs({
			args: rest,
			options: {
				subject: { type: 'string' },
				kind: { type: 'string' },
				date: { type: 'string' },
				evidence: { type: 'string' },
				issuer: { type: 'string' },
				'issuer-id': { type: 'string' },
				'issuer-name': { type: 'string' },
				issn: { type: 'string' },
				reason: { type: 'string' },
				rating: { type: 'string' },
				replacement: { type: 'string' },
				reinstates: { type: 'string', multiple: true, default: [] },
				by: { type: 'string' },
			},
		});
		const missing = ['subject', 'kind', 'date', 'evidence', 'issuer'].filter((k) => !values[k as keyof typeof values]);
		if (missing.length > 0) {
			console.error(`Missing: ${missing.map((m) => `--${m}`).join(', ')}`);
			return 2;
		}
		const notice = createNotice({
			subject: values.subject!,
			kind: values.kind!,
			date: values.date!,
			evidenceUrl: values.evidence!,
			issuerKind: values.issuer!,
			issuerId: values['issuer-id'] ?? (await resolveIssuerId()),
			...(values['issuer-name'] ? { issuerName: values['issuer-name'] } : {}),
			...(values.issn ? { subjectIssn: values.issn } : {}),
			...(values.reason ? { reason: values.reason } : {}),
			...(values.rating ? { rating: values.rating } : {}),
			...(values.replacement ? { replacement: values.replacement } : {}),
			...(values.reinstates.length > 0 ? { reinstates: values.reinstates } : {}),
			...(values.by ? { recordedBy: values.by } : {}),
		});
		const trust = await trustFromEnv();
		const authority = authorityOf(notice, trust);
		if (!authority.registered) {
			console.error(
				`warning: issuer "${notice.issuer.id}" is not in the trust registry; this notice will be treated as unverified (caution).`,
			);
		} else if (!authority.inScope) {
			console.error(
				`warning: issuer "${notice.issuer.id}" is registered but outside its scope for this subject; this notice will be treated as unverified (caution).`,
			);
		}
		const result = await registerFromEnv().record(notice);
		console.log(JSON.stringify({ ...result, notice }, null, 2));
		return 0;
	}

	if (command === 'import') {
		const { values, positionals } = parseArgs({
			args: rest,
			options: {
				limit: { type: 'string' },
				'dry-run': { type: 'boolean', default: false },
				by: { type: 'string' },
			},
			allowPositionals: true,
		});
		const [source, file] = positionals;
		if (source !== 'retraction-watch' || !file) {
			console.error('Usage: recant import retraction-watch <file.csv> [--limit N] [--dry-run]');
			return 2;
		}
		const limit = values.limit ? Number.parseInt(values.limit, 10) : undefined;
		const importerId = 'importer:retraction-watch';
		if (!(await trustFromEnv()).entries.has(importerId)) {
			console.error(
				`hint: ${importerId} is not in the trust registry; imported notices stay unverified (caution). ` +
					`Run: recant trust add ${importerId} --tier tier-1 --scope global`,
			);
		}
		const register = values['dry-run'] ? undefined : registerFromEnv();
		let parsed = 0;
		let recorded = 0;
		let replaced = 0;
		let duplicates = 0;
		let aliases = 0;
		let aliasesStored = 0;
		let skipped = 0;
		const firstSkipped: { record: number; reason: string }[] = [];
		const pendingAliases: Alias[] = [];
		const flushAliases = async () => {
			if (!register?.recordAliases || pendingAliases.length === 0) return;
			aliasesStored += await register.recordAliases(pendingAliases.splice(0));
		};
		for await (const event of importRetractionWatchStream(createReadStream(file), {
			...(limit !== undefined && Number.isFinite(limit) ? { limit } : {}),
			...(values.by ? { recordedBy: values.by } : {}),
		})) {
			if (event.notice) {
				parsed++;
				if (register) {
					const result = await register.record(event.notice);
					if (result.status === 'duplicate') duplicates++;
					else {
						recorded++;
						if (result.status === 'replaced') replaced++;
					}
				}
			}
			if (event.alias) {
				aliases++;
				if (register) {
					pendingAliases.push(event.alias);
					if (pendingAliases.length >= 500) await flushAliases();
				}
			}
			if (event.skipped) {
				skipped++;
				if (firstSkipped.length < 10) firstSkipped.push(event.skipped);
			}
		}
		await flushAliases();
		console.log(
			JSON.stringify(
				{
					parsed,
					recorded,
					replaced,
					duplicates,
					aliases,
					aliasesStored,
					skipped,
					firstSkipped,
					dryRun: values['dry-run'],
				},
				null,
				2,
			),
		);
		return 0;
	}

	console.error(`Unknown command "${command}".\n\n${HELP}`);
	return 2;
}

main(process.argv.slice(2)).then(
	(code) => {
		if (code >= 0) process.exitCode = code;
	},
	(error) => {
		if (error instanceof NoticeValidationError) console.error(`Invalid notice: ${error.message}`);
		else console.error(error instanceof Error ? error.message : error);
		process.exitCode = 2;
	},
);
