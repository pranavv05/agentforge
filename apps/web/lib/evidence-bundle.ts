import { ARTIFACT_KINDS, type EvidenceBundle, EvidenceBundleSchema } from '@agentforge/contract';
import { type Db, canonicalize, sha256Hex } from '@agentforge/db';
import {
  getSpecGate,
  listApprovals,
  listArtifactVersions,
  listAuditEntries,
  listTasks,
  requireSpecById,
} from '@agentforge/orchestrator';
import { presentApproval, presentArtifact, presentAuditEntry, presentSpec } from './present';

/**
 * A spec's receipt, as one document.
 *
 * Everything that decided the spec, every artifact version, every approval, the whole
 * audit trail, the tasks and the gate's verdicts, plus a SHA-256 over the canonical JSON
 * of all of it. The hash is what makes the file worth handing to someone: they can
 * recompute it and know nothing was edited after export.
 */
export function buildEvidenceBundle(db: Db, specId: string, now = new Date()): EvidenceBundle {
  const spec = requireSpecById(db, specId);

  const body = {
    format: 'agentforge.evidence/v1' as const,
    exported_at: now.toISOString(),
    spec: presentSpec(spec),
    artifacts: ARTIFACT_KINDS.flatMap((kind) => listArtifactVersions(db, specId, kind)).map(
      presentArtifact,
    ),
    approvals: listApprovals(db, specId).map(presentApproval),
    audit: listAuditEntries(db, specId).map(presentAuditEntry),
    tasks: [...listTasks(db, specId)],
    gate: getSpecGate(db, specId),
  };

  return EvidenceBundleSchema.parse({ ...body, sha256: evidenceHash(body) });
}

/** The hash a bundle carries: SHA-256 over the canonical JSON of every other field. */
export function evidenceHash(bundle: Omit<EvidenceBundle, 'sha256'> | EvidenceBundle): string {
  const rest: Record<string, unknown> = { ...bundle };
  Reflect.deleteProperty(rest, 'sha256');
  return sha256Hex(canonicalize(rest));
}

/** A download name that says what the file is and cannot carry a path. */
export function evidenceFileName(specId: string): string {
  return `agentforge-evidence-${specId.replace(/[^A-Za-z0-9_-]/g, '')}.json`;
}
