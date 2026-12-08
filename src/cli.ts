#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { checkSources, formatCheck } from './check.js';
import { registerFromEnv } from './config.js';
import { resolveIssuerId } from './identity.js';
import { importRetractionWatch } from './importers/retraction-watch.js';
import { serveStdio } from './mcp.js';
import { createNotice, NoticeValidationError } from './notice.js';

const HELP = `recant: check sources against a shared register of retractions and corrections

Usage:
  recant check [--json] <text or identifiers...>   (or pipe text on stdin)
  recant add --subject <id> --kind <kind> --date YYYY-MM-DD --evidence <url>
             --issuer <issuer-kind> [--issuer-id <id>] [--issuer-name <name>] [--reason <text>]
             [--rating <rating>] [--replacement <id>] [--by <recorder>]
  recant import retraction-watch <file.csv> [--limit N] [--dry-run]
  recant mcp                                        (MCP server on stdio)

Kinds:    retraction, correction, expression-of-concern, withdrawal, reinstatement, fact-check
Issuers:  publisher, journal, author, fact-checker, registry-import, community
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
		serveStdio(registerFromEnv());
		return -1; // keep running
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
		const result = await checkSources(registerFromEnv(), { text });
		console.log(values.json ? JSON.stringify(result, null, 2) : formatCheck(result));
		return result.results.some((r) => r.verdict === 'do-not-cite') ? 1 : 0;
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
				reason: { type: 'string' },
				rating: { type: 'string' },
				replacement: { type: 'string' },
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
			...(values.reason ? { reason: values.reason } : {}),
			...(values.rating ? { rating: values.rating } : {}),
			...(values.replacement ? { replacement: values.replacement } : {}),
			...(values.by ? { recordedBy: values.by } : {}),
		});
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
		const report = importRetractionWatch(await readFile(file, 'utf8'), {
			...(limit !== undefined && Number.isFinite(limit) ? { limit } : {}),
			...(values.by ? { recordedBy: values.by } : {}),
		});
		let recorded = 0;
		let replaced = 0;
		let duplicates = 0;
		if (!values['dry-run']) {
			const register = registerFromEnv();
			for (const notice of report.notices) {
				const r = await register.record(notice);
				if (r.status === 'duplicate') duplicates++;
				else {
					recorded++;
					if (r.status === 'replaced') replaced++;
				}
			}
		}
		console.log(
			JSON.stringify(
				{
					parsed: report.notices.length,
					recorded,
					replaced,
					duplicates,
					skipped: report.skipped.length,
					firstSkipped: report.skipped.slice(0, 10),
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
