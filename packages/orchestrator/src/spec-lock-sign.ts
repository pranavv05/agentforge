import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
  sign,
  verify,
} from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  type SpecLock,
  type SpecLockBody,
  SpecLockSchema,
  ValidationError,
} from '@agentforge/contract';
import { canonicalize, contentHashOf, resolveDbPath } from '@agentforge/db';

/**
 * Signing and verifying spec locks.
 *
 * Ed25519, because CI must verify with no secret: the server keeps the private key next to
 * its database, and only the public key goes into the repository. A lock edited by hand
 * or by an agent (say, to add a file to its own scope) no longer verifies.
 */

export interface LockSigner {
  readonly privateKey: KeyObject;
  readonly publicKeyPem: string;
  readonly keyId: string;
}

/** First 16 hex characters of SHA-256 over the public key's DER bytes. */
export function keyIdOf(publicKey: KeyObject): string {
  const der = publicKey.export({ type: 'spki', format: 'der' });
  return createHash('sha256').update(der).digest('hex').slice(0, 16);
}

/** `SDD_LOCK_KEY_PATH`, else `spec-lock-signing.key` next to the database. */
export function defaultSigningKeyPath(): string {
  const configured = process.env['SDD_LOCK_KEY_PATH'];
  if (configured !== undefined && configured.trim() !== '') return configured;
  return join(dirname(resolveDbPath()), 'spec-lock-signing.key');
}

/**
 * Loads the server's signing key, creating it on first use.
 *
 * Created with mode 0600, because whoever holds it can sign a lock that CI will accept.
 */
export function loadOrCreateSigner(path: string = defaultSigningKeyPath()): LockSigner {
  let privateKey: KeyObject;
  if (existsSync(path)) {
    privateKey = createPrivateKey(readFileSync(path, 'utf8'));
    if (privateKey.asymmetricKeyType !== 'ed25519') {
      throw new ValidationError(`the spec lock signing key at ${path} is not an Ed25519 key`);
    }
  } else {
    const pair = generateKeyPairSync('ed25519');
    privateKey = pair.privateKey;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    chmodSync(path, 0o600);
  }
  const publicKey = createPublicKey(privateKey);
  return {
    privateKey,
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    keyId: keyIdOf(publicKey),
  };
}

export function signLockBody(body: SpecLockBody, signer: LockSigner): SpecLock {
  const signature = sign(null, Buffer.from(canonicalize(body), 'utf8'), signer.privateKey);
  return { ...body, signature: signature.toString('base64') };
}

export type LockVerdict =
  { readonly ok: true; readonly lock: SpecLock } | { readonly ok: false; readonly reason: string };

/**
 * Checks a lock's shape, signature and approval hashes.
 *
 * Order matters for the message: a lock that fails to parse, a key mismatch, a bad
 * signature, then content that does not hash to what was approved.
 */
export function verifySpecLock(raw: unknown, publicKeyPem: string): LockVerdict {
  const parsed = SpecLockSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      ok: false,
      reason: `the lock file is not a valid spec lock (${first?.path.join('.') ?? '?'}: ${first?.message ?? 'invalid'})`,
    };
  }
  const lock = parsed.data;

  let publicKey: KeyObject;
  try {
    publicKey = createPublicKey(publicKeyPem);
  } catch {
    return { ok: false, reason: 'the committed public key cannot be read' };
  }
  if (publicKey.asymmetricKeyType !== 'ed25519') {
    return { ok: false, reason: 'the committed public key is not an Ed25519 key' };
  }
  if (keyIdOf(publicKey) !== lock.key_id) {
    return {
      ok: false,
      reason: `the lock was signed by key ${lock.key_id}, not the committed key ${keyIdOf(publicKey)}`,
    };
  }

  const { signature, ...body } = lock;
  const valid = verify(
    null,
    Buffer.from(canonicalize(body), 'utf8'),
    publicKey,
    Buffer.from(signature, 'base64'),
  );
  if (!valid) {
    return { ok: false, reason: 'the signature does not match: the lock was edited after export' };
  }

  for (const kind of ['requirements', 'design', 'tasks'] as const) {
    const artifact = lock.artifacts[kind];
    if (contentHashOf(artifact.content) !== artifact.content_hash) {
      return { ok: false, reason: `the ${kind} content does not hash to its recorded hash` };
    }
    const approval = lock.approvals.find((a) => a.kind === kind);
    if (approval?.content_hash !== artifact.content_hash) {
      return { ok: false, reason: `no approval binds to the ${kind} content in the lock` };
    }
  }
  return { ok: true, lock };
}
