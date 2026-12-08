import { createInterface } from 'node:readline';
import { checkSources, formatCheck, MAX_SOURCES_PER_CHECK } from './check.js';
import type { Register } from './register.js';
import type { TrustRegistry } from './trust.js';

export interface McpOptions {
	trust?: TrustRegistry;
}

/**
 * Minimal Model Context Protocol server over stdio (newline-delimited
 * JSON-RPC 2.0). It exposes one read-only tool, check_sources, so any
 * MCP-capable agent can check its citations before answering.
 *
 * Writing notices is deliberately NOT exposed to agents in v0.1: an agent that
 * can both write and read the register could mark sources it dislikes as
 * retracted. Notices are recorded through the CLI by a person or an importer.
 */

export const PROTOCOL_VERSION = '2025-06-18';
const MAX_TEXT = 200_000;

const TOOLS = [
	{
		name: 'check_sources',
		title: 'Check sources for retractions and corrections',
		description:
			'Checks DOIs, arXiv ids, PubMed ids and URLs against the Recant register of retractions, corrections, ' +
			'expressions of concern and fact-checks. Pass a draft answer or reference list as `text`, or a list of ' +
			'`identifiers`. Verdicts: do-not-cite, caution, no-active-notice, not-in-register. "not-in-register" means ' +
			'no problem has been recorded, not that the source is verified.',
		inputSchema: {
			type: 'object',
			properties: {
				text: { type: 'string', description: 'Free text to scan for source identifiers.' },
				identifiers: {
					type: 'array',
					items: { type: 'string' },
					maxItems: MAX_SOURCES_PER_CHECK,
					description: 'DOIs, arXiv ids, PubMed ids or URLs.',
				},
			},
		},
		annotations: { readOnlyHint: true, openWorldHint: true },
	},
] as const;

type JsonRpcId = string | number | null;
interface JsonRpcRequest {
	jsonrpc: '2.0';
	id?: JsonRpcId;
	method: string;
	params?: Record<string, unknown>;
}

function reply(id: JsonRpcId, result: unknown) {
	return { jsonrpc: '2.0' as const, id, result };
}

function fail(id: JsonRpcId, code: number, message: string) {
	return { jsonrpc: '2.0' as const, id, error: { code, message } };
}

/** Handle one JSON-RPC message. Returns undefined for notifications. */
export async function handleMessage(
	register: Register,
	message: unknown,
	options: McpOptions = {},
): Promise<unknown> {
	const req = message as Partial<JsonRpcRequest> | null;
	if (!req || typeof req !== 'object' || req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
		return fail(null, -32600, 'Invalid Request');
	}
	const id = req.id ?? null;
	const isNotification = req.id === undefined;

	switch (req.method) {
		case 'initialize':
			return reply(id, {
				protocolVersion: PROTOCOL_VERSION,
				capabilities: { tools: { listChanged: false } },
				serverInfo: { name: 'recant', version: '0.1.0' },
				instructions:
					'Call check_sources on every source you plan to cite. Do not cite do-not-cite sources; for caution, tell the user what the notice says and cite the corrected version when one is given.',
			});
		case 'ping':
			return reply(id, {});
		case 'tools/list':
			return reply(id, { tools: TOOLS });
		case 'tools/call': {
			const params = req.params ?? {};
			if (params.name !== 'check_sources') return fail(id, -32602, `Unknown tool: ${String(params.name)}`);
			const args = (params.arguments ?? {}) as { text?: unknown; identifiers?: unknown };
			const text = typeof args.text === 'string' ? args.text.slice(0, MAX_TEXT) : undefined;
			const identifiers = Array.isArray(args.identifiers)
				? args.identifiers.filter((x): x is string => typeof x === 'string').slice(0, MAX_SOURCES_PER_CHECK)
				: undefined;
			if (!text && !identifiers?.length) {
				return reply(id, {
					isError: true,
					content: [{ type: 'text', text: 'Pass `text` or `identifiers`.' }],
				});
			}
			try {
				const result = await checkSources(
					register,
					{
						...(text ? { text } : {}),
						...(identifiers ? { identifiers } : {}),
					},
					{ trust: options.trust },
				);
				return reply(id, {
					content: [{ type: 'text', text: formatCheck(result) }],
					structuredContent: result,
				});
			} catch (error) {
				return reply(id, {
					isError: true,
					content: [{ type: 'text', text: `Register lookup failed: ${(error as Error).message}` }],
				});
			}
		}
		default:
			if (isNotification) return undefined;
			return fail(id, -32601, `Method not found: ${req.method}`);
	}
}

export function serveStdio(register: Register, options: McpOptions = {}): void {
	const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
	rl.on('line', async (line) => {
		if (!line.trim()) return;
		let message: unknown;
		try {
			message = JSON.parse(line);
		} catch {
			process.stdout.write(`${JSON.stringify(fail(null, -32700, 'Parse error'))}\n`);
			return;
		}
		const response = await handleMessage(register, message, options);
		if (response !== undefined) process.stdout.write(`${JSON.stringify(response)}\n`);
	});
}
