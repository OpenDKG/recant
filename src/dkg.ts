import type { Quad } from './rdf.js';

/**
 * Minimal client for the OriginTrail DKG V10 node HTTP API: just the routes
 * Recant needs. Route shapes follow the contract documented in
 * OpenDKG/n8n-nodes-origintrail-dkg (docs/DKG-CONTRACT.md).
 */

export interface DkgConfig {
	/** e.g. http://127.0.0.1:9200 */
	baseUrl: string;
	/** Agent-scoped bearer token. Never the node-admin token. */
	token?: string;
	/** Context Graph that holds the register. */
	contextGraphId: string;
	/** Required by the node for working-memory queries. */
	agentAddress?: string;
	timeoutMs?: number;
	fetchImpl?: typeof fetch;
}

export class DkgError extends Error {
	constructor(
		message: string,
		readonly status: number,
		readonly body: unknown,
	) {
		super(message);
		this.name = 'DkgError';
	}
}

export interface ShareOutcome {
	status: 'shared' | 'already-shared' | 'pending';
	jobId?: string;
	raw: unknown;
}

export class DkgClient {
	private readonly baseUrl: string;
	private readonly fetchImpl: typeof fetch;

	constructor(private readonly config: DkgConfig) {
		const url = new URL(config.baseUrl);
		if (url.protocol !== 'http:' && url.protocol !== 'https:') {
			throw new Error('DKG baseUrl must be http(s)');
		}
		this.baseUrl = config.baseUrl.replace(/\/+$/, '');
		this.fetchImpl = config.fetchImpl ?? fetch;
	}

	get contextGraphId(): string {
		return this.config.contextGraphId;
	}

	private async request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
		const headers: Record<string, string> = { accept: 'application/json' };
		if (body !== undefined) headers['content-type'] = 'application/json';
		if (this.config.token) headers.authorization = `Bearer ${this.config.token}`;
		const init: RequestInit = {
			method,
			headers,
			signal: AbortSignal.timeout(this.config.timeoutMs ?? 30_000),
		};
		if (body !== undefined) init.body = JSON.stringify(body);
		const res = await this.fetchImpl(`${this.baseUrl}${path}`, init);
		const text = await res.text();
		let parsed: unknown = text;
		try {
			parsed = text.length > 0 ? JSON.parse(text) : null;
		} catch {
			// keep raw text
		}
		if (!res.ok) {
			throw new DkgError(`DKG ${method} ${path} failed with HTTP ${res.status}`, res.status, parsed);
		}
		return parsed as T;
	}

	private kaPath(name: string, suffix: string): string {
		return `/api/knowledge-assets/${encodeURIComponent(name)}${suffix}`;
	}

	identity(): Promise<unknown> {
		return this.request('GET', '/api/agent/identity');
	}

	createAsset(name: string): Promise<unknown> {
		return this.request('POST', '/api/knowledge-assets', { contextGraphId: this.contextGraphId, name });
	}

	write(name: string, quads: Quad[]): Promise<unknown> {
		return this.request('POST', this.kaPath(name, '/wm/write'), { contextGraphId: this.contextGraphId, quads });
	}

	finalize(name: string): Promise<unknown> {
		return this.request('POST', this.kaPath(name, '/wm/finalize'), { contextGraphId: this.contextGraphId });
	}

	/**
	 * Share a sealed asset to Shared Working Memory. Success requires
	 * `swmShared: true`; a 409 with `existingJobId` means a share is already
	 * running and must be polled, not resent.
	 */
	async share(name: string): Promise<ShareOutcome> {
		try {
			const raw = await this.request<Record<string, unknown>>('POST', this.kaPath(name, '/swm/share'), {
				contextGraphId: this.contextGraphId,
				entities: 'all',
			});
			if (raw && raw.swmShared === true) return { status: 'shared', raw };
			const jobId = typeof raw?.jobId === 'string' ? raw.jobId : undefined;
			if (jobId || raw?.catalogHandoff) return { status: 'pending', ...(jobId ? { jobId } : {}), raw };
			throw new DkgError('share returned 200 without swmShared: true', 200, raw);
		} catch (error) {
			if (error instanceof DkgError && error.status === 409) {
				const body = error.body as Record<string, unknown> | null;
				const jobId = typeof body?.existingJobId === 'string' ? body.existingJobId : undefined;
				return { status: 'already-shared', ...(jobId ? { jobId } : {}), raw: body };
			}
			throw error;
		}
	}

	query(sparql: string, view: 'working-memory' | 'shared-working-memory' = 'shared-working-memory'): Promise<unknown> {
		const body: Record<string, unknown> = { contextGraphId: this.contextGraphId, view, sparql };
		if (view === 'working-memory') {
			if (!this.config.agentAddress) throw new Error('agentAddress is required for working-memory queries');
			body.agentAddress = this.config.agentAddress;
			body.includeSharedMemory = true;
		} else if (this.config.agentAddress) {
			body.agentAddress = this.config.agentAddress;
		}
		return this.request('POST', '/api/query', body);
	}
}
