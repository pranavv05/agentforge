import {
  DesignProposalSchema,
  RequirementsProposalSchema,
  SPEC_LOCK_FORMAT,
  SPEC_LOCK_KEY_FILE,
  type SpecLock,
  type SpecLockBody,
  type SpecLockTest,
  TasksProposalSchema,
  ValidationError,
  specLockFile,
} from '@agentforge/contract';
import type { Db } from '@agentforge/db';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { z } from 'zod';
import { latestApproval, listApprovals } from './approvals.ts';
import { getHeadArtifact } from './artifacts.ts';
import { assertSafeGlob } from './globs.ts';
import { type LockSigner, signLockBody } from './spec-lock-sign.ts';
import { requireSpecById } from './specs.ts';
import { listTestRuns } from './test-runs.ts';

/**
 * Builds the signed spec lock for a spec, from the database.
 *
 * Refused unless requirements, design and tasks are each approved *at their current
 * version*: a lock is a statement that a named human approved exactly this content, so
 * exporting a draft would be a false statement with a valid signature.
 */

const KINDS = [
  ['requirements', RequirementsProposalSchema],
  ['design', DesignProposalSchema],
  ['tasks', TasksProposalSchema],
] as const;

function approvedContent<T extends z.ZodType>(
  db: Db,
  specId: string,
  kind: 'requirements' | 'design' | 'tasks',
  schema: T,
  required: number,
) {
  const head = getHeadArtifact(db, specId, kind);
  const decision = latestApproval(db, specId, kind);
  if (
    head === undefined ||
    decision?.decision !== 'approve' ||
    decision.artifactVersionId !== head.id ||
    decision.contentHash !== head.contentHash
  ) {
    throw new ValidationError(
      `the ${kind} of spec ${specId} are not approved at their current version; approve ` +
        'requirements, design and tasks before exporting a spec lock',
      { spec_id: specId, kind },
    );
  }

  // Every person who approved this exact version, first decision each, oldest first.
  const seen = new Set<string>();
  const approvals = listApprovals(db, specId)
    .filter(
      (a) => a.artifactKind === kind && a.artifactVersionId === head.id && a.decision === 'approve',
    )
    .reverse()
    .filter((a) => (seen.has(a.actor) ? false : (seen.add(a.actor), true)));
  if (approvals.length < required) {
    throw new ValidationError(
      `the ${kind} of spec ${specId} need ${String(required)} different approvers and have ` +
        `${String(approvals.length)}; a lock can only record a decision the team actually made`,
      { spec_id: specId, kind, required_approvals: required },
    );
  }

  return {
    artifact: {
      version: head.version,
      content_hash: head.contentHash,
      content: schema.parse(JSON.parse(head.contentJson)),
    },
    approvals: approvals.map((a) => ({
      kind,
      content_hash: a.contentHash,
      actor: a.actor,
      approved_at: a.createdAt,
    })),
  };
}

/**
 * The tests the gate saw pass, latest per criterion, with the commit they passed at.
 *
 * Only runs that allowed a completion: green suite, fail-before proof held, scope not
 * blocked, no secrets. The same rule as the trace view, so the lock and the screen agree.
 */
export function gateTests(db: Db, specId: string): SpecLockTest[] {
  const byCriterion = new Map<string, SpecLockTest>();
  for (const run of listTestRuns(db, specId)) {
    const allowed =
      run.passed &&
      (run.proof === null || run.proof.failed_before) &&
      !(run.scope?.blocked ?? false) &&
      (run.secrets?.length ?? 0) === 0;
    if (!allowed) continue;
    for (const ref of run.test_refs) {
      byCriterion.set(ref.criterion_id, {
        criterion_id: ref.criterion_id,
        test_ref: ref.test_ref,
        commit: run.commit_sha,
      });
    }
  }
  return [...byCriterion.values()].sort((a, b) => a.criterion_id.localeCompare(b.criterion_id));
}

export interface BuildSpecLockInput {
  readonly signer: LockSigner;
  /** Globs the PR may change beyond the files the tasks cite. */
  readonly allow?: readonly string[];
  /** Who asked for the export; recorded in the lock. */
  readonly actor: string;
  readonly now?: () => Date;
}

export function buildSpecLock(db: Db, specId: string, input: BuildSpecLockInput): SpecLock {
  const spec = requireSpecById(db, specId);
  const [requirements, design, tasks] = KINDS.map(([kind, schema]) =>
    approvedContent(db, specId, kind, schema, spec.requiredApprovals),
  ) as [
    ReturnType<typeof approvedContent<typeof RequirementsProposalSchema>>,
    ReturnType<typeof approvedContent<typeof DesignProposalSchema>>,
    ReturnType<typeof approvedContent<typeof TasksProposalSchema>>,
  ];

  const body: SpecLockBody = {
    format: SPEC_LOCK_FORMAT,
    spec: { id: spec.id, title: spec.title, mode: spec.mode },
    exported_at: (input.now?.() ?? new Date()).toISOString(),
    exported_by: input.actor,
    artifacts: {
      requirements: requirements.artifact,
      design: design.artifact,
      tasks: tasks.artifact,
    },
    approvals: [...requirements.approvals, ...design.approvals, ...tasks.approvals],
    ...(spec.requiredApprovals > 1 ? { required_approvals: spec.requiredApprovals } : {}),
    tests: gateTests(db, specId),
    scope: { allow: [...new Set((input.allow ?? []).map(assertSafeGlob))] },
    key_id: input.signer.keyId,
  };
  return signLockBody(body, input.signer);
}

/** Pretty JSON with a trailing newline, so the committed file diffs cleanly. */
export function serializeSpecLock(lock: SpecLock): string {
  return `${JSON.stringify(lock, null, 2)}\n`;
}

/**
 * Writes the lock and the public key into a repository, ready to commit.
 *
 * Returns the repository-relative paths written. Nothing is committed: the developer
 * commits the lock with the work, like any other file.
 */
export function writeSpecLockFiles(
  repoDir: string,
  lock: SpecLock,
  signer: LockSigner,
): readonly string[] {
  const files: [string, string][] = [
    [specLockFile(lock.spec.id), serializeSpecLock(lock)],
    [SPEC_LOCK_KEY_FILE, signer.publicKeyPem],
  ];
  for (const [relativePath, contents] of files) {
    const target = join(repoDir, relativePath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, contents);
  }
  return files.map(([p]) => p);
}
