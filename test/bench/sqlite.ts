import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkSources } from '../../src/check.js';
import { createNotice } from '../../src/notice.js';
import { SqliteRegister } from '../../src/sqlite.js';
import { createTrustRegistry } from '../../src/trust.js';

/**
 * SQLite scale benchmark. Not part of npm test: it generates synthetic notices
 * and measures the real checkSources path at a configurable size.
 *
 *   npm run build
 *   node dist/test/bench/sqlite.js [noticeCount] [identifiers]
 */

const NOTICE_COUNT = Math.max(1000, Number(process.argv[2] ?? 200_000));
const IDENTIFIERS = Math.max(1, Math.min(200, Number(process.argv[3] ?? 100)));
const BATCH = 1000;

function percentile(values: number[], p: number): number {
	const sorted = [...values].sort((a, b) => a - b);
	const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
	return sorted[index] ?? 0;
}

const dir = await mkdtemp(join(tmpdir(), 'recant-bench-'));
try {
	const dbPath = join(dir, 'bench.sqlite');
	const register = SqliteRegister.openSync(dbPath);

	const generationStart = performance.now();
	const notices = Array.from({ length: NOTICE_COUNT }, (_, index) =>
		createNotice({
			subject: `10.5555/bench.${index}`,
			kind: 'retraction',
			date: '2024-01-01',
			evidenceUrl: `https://doi.org/10.5555/bench.notice.${index}`,
			issuerKind: 'registry-import',
			issuerId: 'importer:retraction-watch',
			recordedAt: '2024-02-01T00:00:00.000Z',
		}),
	);
	const generationMs = performance.now() - generationStart;

	const recordStart = performance.now();
	for (let i = 0; i < notices.length; i += BATCH) {
		await register.recordMany(notices.slice(i, i + BATCH));
	}
	const recordMs = performance.now() - recordStart;
	const size = await register.size();

	const trust = createTrustRegistry([
		{ issuerId: 'importer:retraction-watch', tier: 'tier-1', scopes: ['global'], name: 'Retraction Watch' },
	]);
	const subjects = notices.slice(0, IDENTIFIERS).map((notice) => notice.subject);
	const coldStart = performance.now();
	await checkSources(register, { identifiers: subjects }, { trust });
	const coldMs = performance.now() - coldStart;
	for (let i = 0; i < 4; i++) {
		await checkSources(register, { identifiers: subjects }, { trust });
	}
	const checkTimes: number[] = [];
	let checked = 0;
	for (let i = 0; i < 50; i++) {
		const start = performance.now();
		const result = await checkSources(register, { identifiers: subjects }, { trust });
		checkTimes.push(performance.now() - start);
		checked = result.checked;
	}

	const dbStat = await stat(dbPath);
	const walStat = await stat(`${dbPath}-wal`).catch(() => ({ size: 0 }));
	console.log(
		JSON.stringify(
			{
				notices: NOTICE_COUNT,
				identifiers: IDENTIFIERS,
				checked,
				generationMs: Number(generationMs.toFixed(1)),
				recordMs: Number(recordMs.toFixed(1)),
				noticesPerSecond: Number(((NOTICE_COUNT / recordMs) * 1000).toFixed(0)),
				size,
				dbBytes: dbStat.size + walStat.size,
				coldMs: Number(coldMs.toFixed(2)),
				checkMs: {
					p50: Number(percentile(checkTimes, 50).toFixed(2)),
					p95: Number(percentile(checkTimes, 95).toFixed(2)),
					p99: Number(percentile(checkTimes, 99).toFixed(2)),
					max: Number(Math.max(...checkTimes).toFixed(2)),
				},
			},
			null,
			2,
		),
	);
	register.close();
} finally {
	await rm(dir, { recursive: true, force: true });
}
