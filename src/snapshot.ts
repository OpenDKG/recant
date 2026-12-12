import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { defaultBackend } from './config.js';
import { LocalRegister } from './register.js';

/**
 * A snapshot manifest is a plain, offline description of a local register:
 * counts, the files that make it up, and their SHA-256. It can be signed with a
 * detached Ed25519 signature over the exact manifest bytes. Evidence-kit is a
 * DKG Knowledge Asset verifier, not a manifest signer; it is not replaced here.
 */
export const SNAPSHOT_FORMAT = 'recant-snapshot/1';
export const SNAPSHOT_SIGNATURE_FORMAT = 'recant-signature/1';

export interface SnapshotFile {
	path: string;
	sha256: string;
	bytes: number;
}

export interface SnapshotManifest {
	format: typeof SNAPSHOT_FORMAT;
	version: string;
	generatedAt: string;
	backend: string;
	counts: { notices: number; aliases: number };
	files: { notices?: SnapshotFile; aliases?: SnapshotFile };
}

export interface SnapshotOptions {
	outDir: string;
	store?: string;
	backend?: string;
	now?: Date;
	/** PEM private key; when set, createSnapshot also writes manifest.sig.json. */
	signKey?: string;
}

export interface SnapshotSignature {
	format: typeof SNAPSHOT_SIGNATURE_FORMAT;
	algorithm: 'ed25519';
	/** SHA-256 fingerprint of the signer's public key (DER SPKI). */
	keyId: string;
	/** PEM SPKI public key, convenient for self-contained verification. */
	publicKey: string;
	/** Base64 Ed25519 signature over the exact manifest bytes. */
	signature: string;
	manifestSha256: string;
	signedAt: string;
}

export interface SnapshotVerification {
	ok: boolean;
	manifestPath: string;
	signaturePath: string;
	keyId: string;
	manifestSha256: string;
	reason?: string;
}

export interface SnapshotKeyPair {
	privateKeyPath: string;
	publicKeyPath: string;
	keyId: string;
}

const require = createRequire(import.meta.url);
const PACKAGE = require('../../package.json') as { version?: string };

function sha256Hex(data: Uint8Array | string): string {
	return createHash('sha256').update(data).digest('hex');
}

function publicKeyId(publicKey: KeyObject): string {
	const der = publicKey.export({ type: 'spki', format: 'der' });
	return sha256Hex(der);
}

// Record only the basename in the manifest: an absolute store path would
// leak the local filesystem layout into a signed, shareable artifact.
async function fileInfo(path: string): Promise<SnapshotFile | undefined> {
	try {
		const data = await readFile(path);
		return {
			path: basename(path),
			sha256: sha256Hex(data),
			bytes: data.length,
		};
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
		throw error;
	}
}

export async function createSnapshot(
	options: SnapshotOptions,
): Promise<{ manifestPath: string; manifest: SnapshotManifest; signaturePath?: string }> {
	const backend = (
		options.backend ??
		(options.store ? 'local' : process.env.RECANT_BACKEND?.trim() || defaultBackend())
	).toLowerCase();
	if (backend !== 'local') {
		throw new Error('snapshot currently supports the local JSONL backend only; export or re-import into JSONL');
	}
	const store = options.store ?? process.env.RECANT_STORE ?? '.recant/notices.jsonl';
	const aliasPath = `${store}.aliases.jsonl`;
	const register = new LocalRegister(store);
	const counts = {
		notices: await register.size(),
		aliases: await register.aliasCount(),
	};
	const manifest: SnapshotManifest = {
		format: SNAPSHOT_FORMAT,
		version: PACKAGE.version ?? '0.0.0',
		generatedAt: (options.now ?? new Date()).toISOString(),
		backend,
		counts,
		files: {
			...(await fileInfo(store).then((file) => (file ? { notices: file } : {}))),
			...(await fileInfo(aliasPath).then((file) => (file ? { aliases: file } : {}))),
		},
	};
	await mkdir(options.outDir, { recursive: true });
	const manifestPath = join(options.outDir, 'manifest.json');
	await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
	if (!options.signKey) return { manifestPath, manifest };
	const signed = await signSnapshot(manifestPath, options.signKey, options.now ?? new Date());
	return { manifestPath, manifest, signaturePath: signed.signaturePath };
}

export async function generateSnapshotKeyPair(
	outDir = '.recant/keys',
): Promise<SnapshotKeyPair> {
	const { privateKey, publicKey } = generateKeyPairSync('ed25519');
	const privateKeyPath = join(outDir, 'snapshot-private.pem');
	const publicKeyPath = join(outDir, 'snapshot-public.pem');
	await mkdir(outDir, { recursive: true });
	await writeFile(privateKeyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), {
		encoding: 'utf8',
		mode: 0o600,
	});
	await writeFile(publicKeyPath, publicKey.export({ type: 'spki', format: 'pem' }), 'utf8');
	return { privateKeyPath, publicKeyPath, keyId: publicKeyId(publicKey) };
}

export async function signSnapshot(
	manifestPath: string,
	privateKeyPath: string,
	now: Date = new Date(),
): Promise<{ signaturePath: string; signature: SnapshotSignature }> {
	const data = await readFile(manifestPath);
	const privateKey = createPrivateKey(await readFile(privateKeyPath, 'utf8'));
	if (privateKey.asymmetricKeyType !== 'ed25519') {
		throw new Error(`snapshot signing key is ${privateKey.asymmetricKeyType ?? 'unknown'}, not ed25519`);
	}
	const publicKey = createPublicKey(privateKey);
	const signature: SnapshotSignature = {
		format: SNAPSHOT_SIGNATURE_FORMAT,
		algorithm: 'ed25519',
		keyId: publicKeyId(publicKey),
		publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
		signature: sign(null, data, privateKey).toString('base64'),
		manifestSha256: sha256Hex(data),
		signedAt: now.toISOString(),
	};
	const signaturePath = join(dirname(manifestPath), 'manifest.sig.json');
	await writeFile(signaturePath, `${JSON.stringify(signature, null, 2)}\n`, 'utf8');
	return { signaturePath, signature };
}

export async function verifySnapshot(
	manifestPath: string,
	options: { publicKeyPath?: string } = {},
): Promise<SnapshotVerification> {
	const signaturePath = join(dirname(manifestPath), 'manifest.sig.json');
	const data = await readFile(manifestPath);
	const signature = JSON.parse(await readFile(signaturePath, 'utf8')) as SnapshotSignature;
	const result: SnapshotVerification = {
		ok: false,
		manifestPath,
		signaturePath,
		keyId: signature.keyId,
		manifestSha256: signature.manifestSha256,
	};
	if (signature.format !== SNAPSHOT_SIGNATURE_FORMAT || signature.algorithm !== 'ed25519') {
		return { ...result, reason: 'signature format or algorithm is not supported' };
	}
	const keyPem = options.publicKeyPath
		? await readFile(options.publicKeyPath, 'utf8')
		: signature.publicKey;
	const publicKey = createPublicKey(keyPem);
	const keyId = publicKeyId(publicKey);
	const hash = sha256Hex(data);
	const signatureOk = verify(null, data, publicKey, Buffer.from(signature.signature, 'base64'));
	const hashOk = hash === signature.manifestSha256;
	const keyOk = options.publicKeyPath ? true : keyId === signature.keyId;
	return {
		...result,
		ok: signatureOk && hashOk && keyOk,
		keyId,
		manifestSha256: hash,
		...(signatureOk && hashOk && keyOk
			? {}
			: {
					reason: !signatureOk
						? 'manifest signature does not verify'
						: !hashOk
							? 'manifest hash does not match the signed hash'
							: 'public key does not match the signature key id',
				}),
	};
}

export function formatSnapshotVerification(verification: SnapshotVerification): string {
	return [
		`${verification.ok ? 'SIGNATURE OK' : 'SIGNATURE FAILED'} ${verification.manifestPath}`,
		`key ${verification.keyId}`,
		`manifest sha256 ${verification.manifestSha256}`,
		...(verification.reason ? [`reason ${verification.reason}`] : []),
	].join('\n');
}

export function formatSnapshot(manifest: SnapshotManifest, manifestPath?: string): string {
	const lines = [
		`snapshot ${manifest.format} version=${manifest.version}`,
		`generated ${manifest.generatedAt} backend=${manifest.backend}`,
		`notices ${manifest.counts.notices} aliases ${manifest.counts.aliases}`,
	];
	for (const [name, file] of Object.entries(manifest.files)) {
		if (file) lines.push(`${name} ${file.sha256} ${file.bytes} bytes ${file.path}`);
	}
	if (manifestPath) lines.push(`manifest ${manifestPath}`);
	return lines.join('\n');
}
