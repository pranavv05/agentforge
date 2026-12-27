import { z } from 'zod';
import {
  DesignProposalSchema,
  RequirementsProposalSchema,
  TasksProposalSchema,
} from './artifacts.ts';

/**
 * The spec lock: an approved spec, committed to the repository it governs.
 *
 * AgentForge's approvals live in its own database, which a pull request's CI cannot see.
 * The lock carries what CI needs to check a PR against the spec without that database:
 * the approved requirements, design and tasks with the hashes the approvals bound to,
 * who approved each one, and the tests the gate saw pass for each acceptance criterion.
 *
 * It is signed with the AgentForge server's Ed25519 key. The public key is committed next
 * to it, so CI verifies the lock with no secret, and an agent that edits the lock to widen
 * its own scope breaks the signature.
 */

export const SPEC_LOCK_FORMAT = 'agentforge.spec-lock/1';

/** Where locks and the server's public key live in a governed repository. */
export const SPEC_LOCK_DIR = '.agentforge';
export const SPEC_LOCK_KEY_FILE = '.agentforge/signing-key.pub';
export const specLockFile = (specId: string): string => `.agentforge/specs/${specId}.lock.json`;

const HashSchema = z.string().regex(/^[0-9a-f]{64}$/);

const lockedArtifact = <T extends z.ZodType>(content: T) =>
  z.strictObject({ version: z.number().int().positive(), content_hash: HashSchema, content });

export const SpecLockApprovalSchema = z.strictObject({
  kind: z.enum(['requirements', 'design', 'tasks']),
  content_hash: HashSchema,
  actor: z.string().min(1),
  approved_at: z.string().min(1),
});

export const SpecLockTestSchema = z.strictObject({
  criterion_id: z.string().min(1),
  test_ref: z.string().min(1),
  /** The commit the gate saw this test pass at, with the fail-before proof holding. */
  commit: z.string().regex(/^[0-9a-f]{40}$/),
});

export const SpecLockBodySchema = z.strictObject({
  format: z.literal(SPEC_LOCK_FORMAT),
  spec: z.strictObject({
    id: z.string().min(1),
    title: z.string().min(1),
    mode: z.enum(['greenfield', 'brownfield']),
  }),
  exported_at: z.string().min(1),
  exported_by: z.string().min(1),
  artifacts: z.strictObject({
    requirements: lockedArtifact(RequirementsProposalSchema),
    design: lockedArtifact(DesignProposalSchema),
    tasks: lockedArtifact(TasksProposalSchema),
  }),
  /**
   * At least one approval per artifact. More than three when the spec needed more than
   * one approver: every person who approved the locked version is listed.
   */
  approvals: z.array(SpecLockApprovalSchema).min(3).max(15),
  /**
   * How many different people had to approve each artifact. Left out when it was 1, so
   * a lock from a one-approver server is byte-for-byte what it was before roles.
   */
  required_approvals: z.number().int().min(2).max(5).optional(),
  tests: z.array(SpecLockTestSchema),
  /**
   * Extra paths the PR may change beyond the files the tasks cite, as globs (`src/**`,
   * `package.json`). Set at export, inside the signature. A greenfield spec's tasks cite
   * nothing, so without this strict scope would allow new files only.
   */
  scope: z.strictObject({ allow: z.array(z.string().min(1).max(200)).max(50) }),
  /** First 16 hex characters of SHA-256 over the public key's DER bytes. */
  key_id: z.string().regex(/^[0-9a-f]{16}$/),
});

export const SpecLockSchema = SpecLockBodySchema.extend({
  /** Base64 Ed25519 signature over the canonical JSON of every other field. */
  signature: z.string().min(1),
});

export type SpecLockBody = z.infer<typeof SpecLockBodySchema>;
export type SpecLock = z.infer<typeof SpecLockSchema>;
export type SpecLockTest = z.infer<typeof SpecLockTestSchema>;

/** One check in a pull request's verdict. */
export interface SpecCheckItem {
  readonly id:
    | 'linked'
    | 'key'
    | 'signature'
    | 'approvals'
    | 'scope'
    | 'tests-mapped'
    | 'tests-pass'
    | 'secrets'
    | 'workflow';
  readonly title: string;
  readonly status: 'pass' | 'fail' | 'warn' | 'skip';
  readonly detail: string;
  /** Up to a few lines naming the files or criteria behind a fail or warn. */
  readonly items?: readonly string[];
}

export interface SpecCheckReport {
  readonly spec_id: string | null;
  readonly spec_title: string | null;
  readonly base: string;
  readonly head: string;
  readonly passed: boolean;
  readonly checks: readonly SpecCheckItem[];
}
