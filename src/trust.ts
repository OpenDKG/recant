import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { isValidIssuerId } from './notice.js';
import type { Notice } from './types.js';

/**
 * Trust is local and explicit. An issuer id is a stable string, not a proof of
 * identity: v0.1.1 has no key registry, so the registry is the list of issuer
 * ids this installation has decided to trust, and the scope says what each one
 * may speak about. Unregistered issuers are unverified and capped at caution.
 */
export const TRUST_TIERS = ['tier-0', 'tier-1', 'tier-2', 'tier-3'] as const;
export type TrustTier = (typeof TRUST_TIERS)[number];

export const TIER_WEIGHT: Record<TrustTier, number> = {
	'tier-0': 0.1,
	'tier-1': 1,
	'tier-2': 0.8,
	'tier-3': 0.3,
};

export interface TrustEntry {
	issuerId: string;
	tier: TrustTier;
	/** `global`, `doi:<prefix>` or `issn:<issn>`. Empty means global. */
	scopes: string[];
	/** Display name controlled by the registry, never by the notice payload. */
	name?: string;
}

export interface TrustRegistry {
	entries: ReadonlyMap<string, TrustEntry>;
}

export interface Authority {
	tier: TrustTier;
	weight: number;
	registered: boolean;
	inScope: boolean;
	outOfScope: boolean;
	displayName?: string;
}

const DOI_PREFIX_RE = /^10\.\d{4,9}$/;
const ISSN_RE = /^\d{4}-?\d{3}[\dxX]$/;

export function normalizeScope(raw: string): string {
	const value = raw.trim().toLowerCase();
	if (value === 'global') return value;
	if (value.startsWith('doi:')) {
		const prefix = value.slice(4).replace(/^https?:\/\/doi\.org\//, '').replace(/\/$/, '');
		if (!DOI_PREFIX_RE.test(prefix)) {
			throw new Error(`scope "${raw}" must be global, doi:<prefix> or issn:<issn>`);
		}
		return `doi:${prefix}`;
	}
	if (value.startsWith('issn:')) {
		const issn = value.slice(5).trim();
		if (!ISSN_RE.test(issn)) {
			throw new Error(`scope "${raw}" must be global, doi:<prefix> or issn:<issn>`);
		}
		return `issn:${issn}`;
	}
	throw new Error(`scope "${raw}" must be global, doi:<prefix> or issn:<issn>`);
}

function normalizeEntry(entry: TrustEntry): TrustEntry {
	if (!isValidIssuerId(entry.issuerId)) throw new Error(`invalid issuerId "${entry.issuerId}"`);
	if (!TRUST_TIERS.includes(entry.tier)) throw new Error(`invalid trust tier "${entry.tier}"`);
	const scopes = entry.scopes.length > 0 ? entry.scopes.map(normalizeScope) : ['global'];
	return { ...entry, scopes: [...new Set(scopes)] };
}

export function createTrustRegistry(entries: readonly TrustEntry[] = []): TrustRegistry {
	return { entries: new Map(entries.map((entry) => [entry.issuerId, normalizeEntry(entry)])) };
}

export function emptyTrustRegistry(): TrustRegistry {
	return createTrustRegistry();
}

function issnDigits(value: string): string {
	return value.replace(/[^0-9xX]/g, '').toLowerCase();
}

export function scopeMatches(
	scope: string,
	notice: Pick<Notice, 'subject'> & { subjectIssn?: string },
): boolean {
	if (scope === 'global') return true;
	if (scope.startsWith('doi:')) {
		const prefix = scope.slice(4);
		const subject = notice.subject.toLowerCase();
		return subject.startsWith(`https://doi.org/${prefix}/`) || subject === `https://doi.org/${prefix}`;
	}
	if (scope.startsWith('issn:')) {
		return notice.subjectIssn !== undefined && issnDigits(notice.subjectIssn) === issnDigits(scope.slice(5));
	}
	return false;
}

/**
 * Resolve the authority a notice actually carries. Out-of-scope and
 * unregistered issuers keep their notice, but it is treated as a tier-3
 * observation and cannot produce `do-not-cite`.
 */
export function authorityOf(
	notice: Pick<Notice, 'issuer' | 'subject'> & { subjectIssn?: string },
	trust: TrustRegistry,
): Authority {
	const entry = trust.entries.get(notice.issuer.id);
	if (!entry) {
		return {
			tier: 'tier-3',
			weight: TIER_WEIGHT['tier-3'],
			registered: false,
			inScope: false,
			outOfScope: true,
		};
	}
	if (!entry.scopes.some((scope) => scopeMatches(scope, notice))) {
		return {
			tier: 'tier-3',
			weight: TIER_WEIGHT['tier-3'],
			registered: true,
			inScope: false,
			outOfScope: true,
			displayName: entry.name ?? entry.issuerId,
		};
	}
	return {
		tier: entry.tier,
		weight: TIER_WEIGHT[entry.tier],
		registered: true,
		inScope: true,
		outOfScope: false,
		displayName: entry.name ?? entry.issuerId,
	};
}

const TRUST_FORMAT_VERSION = 1;

interface TrustFile {
	version: number;
	entries: TrustEntry[];
}

export class TrustStore {
	constructor(private readonly path: string) {}

	async load(): Promise<TrustRegistry> {
		let text: string;
		try {
			text = await readFile(this.path, 'utf8');
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
			return emptyTrustRegistry();
		}
		const parsed = JSON.parse(text) as Partial<TrustFile>;
		if (parsed.version !== TRUST_FORMAT_VERSION || !Array.isArray(parsed.entries)) {
			throw new Error(`trust file "${this.path}" is not a version ${TRUST_FORMAT_VERSION} registry`);
		}
		return createTrustRegistry(parsed.entries);
	}

	async list(): Promise<TrustEntry[]> {
		const registry = await this.load();
		return [...registry.entries.values()].sort((a, b) => a.issuerId.localeCompare(b.issuerId));
	}

	async add(entry: TrustEntry): Promise<TrustEntry> {
		const registry = await this.load();
		const normalized = normalizeEntry(entry);
		const entries = new Map(registry.entries);
		entries.set(normalized.issuerId, normalized);
		const file: TrustFile = {
			version: TRUST_FORMAT_VERSION,
			entries: [...entries.values()].sort((a, b) => a.issuerId.localeCompare(b.issuerId)),
		};
		await mkdir(dirname(this.path), { recursive: true });
		const temp = `${this.path}.tmp`;
		await writeFile(temp, `${JSON.stringify(file, null, 2)}\n`, 'utf8');
		await rename(temp, this.path);
		return normalized;
	}
}
