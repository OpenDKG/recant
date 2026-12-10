#!/usr/bin/env node
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';
import { checkSources, formatCheck } from './check.js';
import { registerFromEnv, trustFromEnv, trustPathFromEnv } from './config.js';
import { formatDoctor, runDoctor } from './doctor.js';
import { formatExplain } from './explain.js';
import { resolveIssuerId } from './identity.js';
import { importRetractionWatchStream } from './importers/retraction-watch.js';
import { importPubmed, parsePubmedXml, pubmedArticlesToReport } from './importers/pubmed.js';
import { europePmcToReport, importEuropePmc, parseEuropePmcResults } from './importers/europepmc.js';
import { crossrefWorksToReport, importCrossref, parseCrossrefWorks } from './importers/crossref.js';
import { importOpenAlex, openAlexToReport, parseOpenAlexWorks } from './importers/openalex.js';
import { serveStdio } from './mcp.js';
import { createNotice, NoticeValidationError } from './notice.js';
import { LocalRegister, recordAll } from './register.js';
import {
	createSnapshot,
	formatSnapshot,
	formatSnapshotVerification,
	generateSnapshotKeyPair,
	verifySnapshot,
} from './snapshot.js';
import { runSync, optionalSyncStoreFromEnv, syncStoreFromEnv } from './sync.js';
import { authorityOf, TrustStore } from './trust.js';
import type { Alias, Notice } from './types.js';

const require = createRequire(import.meta.url);
const PACKAGE_VERSION = (require('../../package.json') as { version?: string }).version ?? '0.0.0';

const HELP = `recant: check sources against a shared register of retractions and corrections

Usage:
  recant check [--json] <text or identifiers...>   (or pipe text on stdin)
  recant --version                                  (print version)
  recant explain <identifier> [--json]              (show how a verdict was reached)
  recant add --subject <id> --kind <kind> --date YYYY-MM-DD --evidence <url>
             --issuer <issuer-kind> [--issuer-id <id>] [--issuer-name <name>]
             [--issn <issn>] [--reason <text>]
             [--rating <rating>] [--replacement <id>] [--by <recorder>]
  recant trust add <issuerId> --tier <tier> [--scope <scope>...] [--name <name>]
  recant trust list [--json]
  recant doctor [--json]                            (check local formats and counts)
  recant snapshot --out <dir> [--sign-key <private.pem>] [--json]
  recant snapshot keygen [--out <dir>]              (ed25519 snapshot key pair)
  recant snapshot verify <manifest.json> [--public-key <pub.pem>] [--json]
  recant sync <source> [--since YYYY-MM-DD] [--limit N] [--force] [--dry-run]
              [--query <q>] [--api-key <key>] [--mailto <addr>]
  recant sync retraction-watch --file <file.csv> [--force] [--dry-run]
  recant sync status [--json]                        (cursors, recent runs, quarantine)
  recant import retraction-watch <file.csv> [--limit N] [--dry-run]
  recant import local <notices.jsonl> [--dry-run]    (copy a JSONL store into the backend)
  recant import pubmed|europepmc|crossref|openalex [--fixture <file>] [--query <q>]
             [--limit N] [--dry-run]
  recant mcp                                        (MCP server on stdio)

Kinds:    retraction, correction, expression-of-concern, withdrawal, reinstatement, fact-check
Issuers:  publisher, journal, author, fact-checker, registry-import, community
Tiers:    tier-0, tier-1, tier-2, tier-3
Scopes:   global, doi:<prefix>, issn:<issn>
Ratings:  false, misleading, mixed, true   (fact-check only)

Backend is chosen with RECANT_BACKEND=local|sqlite|dkg (default: sqlite where available, else local). See README.md for DKG settings.`;

async function readStdin(): Promise<string> {
	if (process.stdin.isTTY) return '';
	const chunks: Buffer[] = [];
	for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
	return Buffer.concat(chunks).toString('utf8');
}

interface ApiImportReport {
	notices: Notice[];
	aliases: Alias[];
	skipped: { record: number; reason: string }[];
}

interface ApiImportOptions {
	limit?: number;
	query?: string;
	baseUrl?: string;
	apiKey?: string;
	mailto?: string;
	recordedBy?: string;
}

async function readApiFixture(
	source: string,
	file: string,
	recordedBy: string | undefined,
): Promise<ApiImportReport> {
	const text = await readFile(file, 'utf8');
	switch (source) {
		case 'pubmed':
			return pubmedArticlesToReport(parsePubmedXml(text), { ...(recordedBy ? { recordedBy } : {}) });
		case 'europepmc':
			return europePmcToReport(parseEuropePmcResults(JSON.parse(text)));
		case 'crossref':
			return crossrefWorksToReport(parseCrossrefWorks(JSON.parse(text)), {
				...(recordedBy ? { recordedBy } : {}),
			});
		case 'openalex':
			return openAlexToReport(parseOpenAlexWorks(JSON.parse(text)));
		default:
			throw new Error(`Unknown import source "${source}"`);
	}
}

async function runApiImport(source: string, options: ApiImportOptions): Promise<ApiImportReport> {
	const common = {
		...(options.limit !== undefined ? { limit: options.limit } : {}),
		...(options.query ? { query: options.query } : {}),
		...(options.baseUrl ? { baseUrl: options.baseUrl } : {}),
		...(options.apiKey ? { apiKey: options.apiKey } : {}),
	};
	switch (source) {
		case 'pubmed':
			return importPubmed({ ...common, ...(options.recordedBy ? { recordedBy: options.recordedBy } : {}) });
		case 'europepmc':
			return importEuropePmc(common);
		case 'crossref':
			return importCrossref({
				...common,
				...(options.mailto ? { mailto: options.mailto } : {}),
				...(options.recordedBy ? { recordedBy: options.recordedBy } : {}),
			});
		case 'openalex':
			return importOpenAlex(common);
		default:
			throw new Error(`Unknown import source "${source}"`);
	}
}

async function main(argv: string[]): Promise<number> {
	const [command, ...rest] = argv;
	if (!command || command === 'help' || command === '--help' || command === '-h') {
		console.log(HELP);
		return 0;
	}

	if (command === '--version' || command === '-v' || command === 'version') {
		console.log(PACKAGE_VERSION);
		return 0;
	}

	if (rest.includes('--help') || rest.includes('-h')) {
		console.log(HELP);
		return 0;
	}

	if (command === 'mcp') {
		serveStdio(registerFromEnv(), {
			trust: await trustFromEnv(),
			sync: optionalSyncStoreFromEnv(),
		});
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

	if (command === 'sync') {
		const [sub, ...syncArgs] = rest;
		if (sub === 'status') {
			const { values } = parseArgs({
				args: syncArgs,
				options: { json: { type: 'boolean', default: false } },
			});
			const store = syncStoreFromEnv();
			const state = await store.load();
			if (values.json) {
				console.log(JSON.stringify(state, null, 2));
			} else {
				const lines = ['source\tcursor\tupdatedAt\tlastRunId'];
				for (const cursor of state.cursors) {
					lines.push(`${cursor.source}\t${cursor.cursor ?? '-'}\t${cursor.updatedAt}\t${cursor.lastRunId}`);
				}
				lines.push(`runs ${state.runs.length}`, `quarantine ${state.quarantine.length}`);
				console.log(lines.join('\n'));
			}
			return 0;
		}
		if (!sub) {
			console.error(
				'Usage: recant sync <source> [--since YYYY-MM-DD] [--limit N] [--force] [--dry-run]\n' +
					'       recant sync retraction-watch --file <file.csv> [--force] [--dry-run]\n' +
					'       recant sync status [--json]',
			);
			return 2;
		}
		const { values } = parseArgs({
			args: syncArgs,
			options: {
				since: { type: 'string' },
				limit: { type: 'string' },
				force: { type: 'boolean', default: false },
				'dry-run': { type: 'boolean', default: false },
				query: { type: 'string' },
				'api-key': { type: 'string' },
				mailto: { type: 'string' },
				'base-url': { type: 'string' },
				file: { type: 'string' },
				by: { type: 'string' },
			},
		});
		const limit = values.limit ? Number.parseInt(values.limit, 10) : undefined;
		const apiKey =
			values['api-key'] ??
			(sub === 'pubmed'
				? process.env.PUBMED_API_KEY
				: sub === 'openalex'
					? process.env.OPENALEX_API_KEY
					: undefined);
		const report = await runSync({
			source: sub,
			register: registerFromEnv(),
			syncStore: syncStoreFromEnv(),
			...(values.since ? { since: values.since } : {}),
			...(values.force ? { force: true } : {}),
			...(limit !== undefined && Number.isFinite(limit) ? { limit } : {}),
			...(values.query ? { query: values.query } : {}),
			...(values['base-url'] ? { baseUrl: values['base-url'] } : {}),
			...(apiKey ? { apiKey } : {}),
			...(values.mailto ? { mailto: values.mailto } : {}),
			...(values.file ? { file: values.file } : {}),
			...(values['dry-run'] ? { dryRun: true } : {}),
			...(values.by ? { recordedBy: values.by } : {}),
		});
		if (
			(sub === 'pubmed' || sub === 'crossref') &&
			!(await trustFromEnv()).entries.has(`importer:${sub}`)
		) {
			console.error(
				`hint: importer:${sub} is not in the trust registry; imported notices stay unverified (caution). ` +
					`Run: recant trust add importer:${sub} --tier tier-1 --scope global`,
			);
		}
		console.log(JSON.stringify(report, null, 2));
		return 0;
	}

	if (command === 'snapshot') {
		const [sub, ...snapshotArgs] = rest;
		if (sub === 'keygen') {
			const { values } = parseArgs({
				args: snapshotArgs,
				options: { out: { type: 'string' } },
			});
			const result = await generateSnapshotKeyPair(values.out ?? '.recant/keys');
			console.log(JSON.stringify(result, null, 2));
			return 0;
		}
		if (sub === 'verify') {
			const { values, positionals } = parseArgs({
				args: snapshotArgs,
				options: {
					'public-key': { type: 'string' },
					json: { type: 'boolean', default: false },
				},
				allowPositionals: true,
			});
			const manifest = positionals[0];
			if (!manifest) {
				console.error('Usage: recant snapshot verify <manifest.json> [--public-key <pub.pem>] [--json]');
				return 2;
			}
			const result = await verifySnapshot(manifest, {
				...(values['public-key'] ? { publicKeyPath: values['public-key'] } : {}),
			});
			console.log(values.json ? JSON.stringify(result, null, 2) : formatSnapshotVerification(result));
			return result.ok ? 0 : 1;
		}
		const { values } = parseArgs({
			args: rest,
			options: {
				out: { type: 'string' },
				json: { type: 'boolean', default: false },
				'sign-key': { type: 'string' },
			},
		});
		if (!values.out) {
			console.error('Usage: recant snapshot --out <dir> [--sign-key <private.pem>] [--json]');
			return 2;
		}
		const { manifest, manifestPath, signaturePath } = await createSnapshot({
			outDir: values.out,
			...(values['sign-key'] ? { signKey: values['sign-key'] } : {}),
		});
		console.log(
			values.json
				? JSON.stringify({ manifest, manifestPath, ...(signaturePath ? { signaturePath } : {}) }, null, 2)
				: `${formatSnapshot(manifest, manifestPath)}${signaturePath ? `\nsignature ${signaturePath}` : ''}`,
		);
		return 0;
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
		const result = await checkSources(registerFromEnv(), { text }, {
			trust: await trustFromEnv(),
			sync: optionalSyncStoreFromEnv(),
		});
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
				fixture: { type: 'string' },
				query: { type: 'string' },
				'api-key': { type: 'string' },
				mailto: { type: 'string' },
				'base-url': { type: 'string' },
			},
			allowPositionals: true,
		});
		const [source, file] = positionals;
		const importUsage =
			'Usage: recant import retraction-watch <file.csv> [--limit N] [--dry-run]\n' +
			'       recant import local <notices.jsonl> [--dry-run]\n' +
			'       recant import pubmed|europepmc|crossref|openalex [--fixture <file>] [--query <q>] [--limit N] [--dry-run]';
		if (!source) {
			console.error(importUsage);
			return 2;
		}
		const limit = values.limit ? Number.parseInt(values.limit, 10) : undefined;
		const limitOption = limit !== undefined && Number.isFinite(limit) ? { limit } : {};

		if (source === 'retraction-watch') {
			if (!file) {
				console.error(importUsage);
				return 2;
			}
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
				...limitOption,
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

		if (source === 'local') {
			if (!file) {
				console.error(importUsage);
				return 2;
			}
			const sourceStore = new LocalRegister(file);
			const notices = await sourceStore.all();
			const aliases = await sourceStore.allAliases();
			const register = values['dry-run'] ? undefined : registerFromEnv();
			const counts = register
				? await recordAll(register, notices)
				: { recorded: 0, replaced: 0, duplicates: 0 };
			let aliasesStored = 0;
			if (register && register.recordAliases && aliases.length > 0) {
				aliasesStored = await register.recordAliases(aliases);
			}
			console.log(
				JSON.stringify(
					{
						source: 'local',
						parsed: notices.length,
						...counts,
						aliases: aliases.length,
						aliasesStored,
						dryRun: values['dry-run'],
					},
					null,
					2,
				),
			);
			return 0;
		}

		const apiSources = new Set(['pubmed', 'europepmc', 'crossref', 'openalex']);
		if (!apiSources.has(source)) {
			console.error(importUsage);
			return 2;
		}
		const apiKey =
			values['api-key'] ??
			(source === 'pubmed' ? process.env.PUBMED_API_KEY : source === 'openalex' ? process.env.OPENALEX_API_KEY : undefined);
		const report = values.fixture
			? await readApiFixture(source, values.fixture, values.by)
			: await runApiImport(source, {
					...limitOption,
					...(values.query ? { query: values.query } : {}),
					...(values['base-url'] ? { baseUrl: values['base-url'] } : {}),
					...(apiKey ? { apiKey } : {}),
					...(values.mailto ? { mailto: values.mailto } : {}),
					...(values.by ? { recordedBy: values.by } : {}),
				});
		if (
			(source === 'pubmed' || source === 'crossref') &&
			!(await trustFromEnv()).entries.has(`importer:${source}`)
		) {
			console.error(
				`hint: importer:${source} is not in the trust registry; imported notices stay unverified (caution). ` +
					`Run: recant trust add importer:${source} --tier tier-1 --scope global`,
			);
		}
		const register = values['dry-run'] ? undefined : registerFromEnv();
		let recorded = 0;
		let replaced = 0;
		let duplicates = 0;
		let aliasesStored = 0;
		if (register) {
			for (const notice of report.notices) {
				const result = await register.record(notice);
				if (result.status === 'duplicate') duplicates++;
				else {
					recorded++;
					if (result.status === 'replaced') replaced++;
				}
			}
			if (register.recordAliases && report.aliases.length > 0) {
				aliasesStored = await register.recordAliases(report.aliases);
			}
		}
		console.log(
			JSON.stringify(
				{
					source,
					parsed: report.notices.length,
					recorded,
					replaced,
					duplicates,
					aliases: report.aliases.length,
					aliasesStored,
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
