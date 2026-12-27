import { z } from 'zod';
import {
  ARTIFACT_KINDS,
  APPROVAL_DECISIONS,
  RETRIEVAL_STRATEGY_NAMES,
  SPEC_MODES,
  SPEC_STATES,
  TASK_STATUSES,
} from './states.ts';
import {
  ApprovalSchema,
  ArtifactVersionSchema,
  AuditEntrySchema,
  ClarificationSchema,
  CostSummarySchema,
  SpecSchema,
  TaskRowSchema,
} from './entities.ts';
import { ContextBundleSchema } from './evidence.ts';
import { ComplianceCoverageSchema, CompliancePackSchema } from './compliance.ts';
import { EntityIdSchema, TaskIdSchema } from './ids.ts';
import { TEAM_ROLES } from './roles.ts';

/**
 * The frozen HTTP contract.
 *
 * This file is the boundary between the backend and the UI. The frontend imports the
 * response schemas and the generated client from here and nothing else, which is what
 * lets the two tracks proceed in parallel against seeded fixtures.
 *
 * Conventions:
 * - request bodies are `strictObject`, so an unexpected field is an error rather than
 *   a silently ignored typo;
 * - every mutating request carries `expected_version` for optimistic locking;
 * - every approval request carries `content_hash`, binding the decision to the exact
 *   bytes reviewed.
 */

// --------------------------------------------------------------------------
// Specs
// --------------------------------------------------------------------------

export const CreateSpecRequestSchema = z
  .strictObject({
    // Trimmed before the length check, so a title of spaces is refused rather than stored
    // as a spec nobody can find in the list.
    title: z.string().trim().min(1).max(300),
    description: z.string().trim().min(1).max(20000),
    mode: z.enum(SPEC_MODES),
    /** Required for brownfield, forbidden for greenfield. Enforced by the refinement. */
    repo_path: z.string().min(1).max(4096).nullable(),
  })
  .refine((v) => (v.mode === 'brownfield' ? v.repo_path !== null : v.repo_path === null), {
    message: 'brownfield specs require repo_path; greenfield specs must not set it',
    path: ['repo_path'],
  });

export type CreateSpecRequest = z.infer<typeof CreateSpecRequestSchema>;

export const CreateSpecResponseSchema = z.strictObject({ spec: SpecSchema });

export const ListSpecsQuerySchema = z.strictObject({
  status: z.enum(SPEC_STATES).nullable(),
  mode: z.enum(SPEC_MODES).nullable(),
  limit: z.coerce.number().int().min(1).max(200),
  offset: z.coerce.number().int().min(0),
});

export type ListSpecsQuery = z.infer<typeof ListSpecsQuerySchema>;

export const ListSpecsResponseSchema = z.strictObject({
  specs: z.array(SpecSchema),
  total: z.number().int().nonnegative(),
});

/** A spec plus everything a detail screen needs, in one round trip. */
export const GetSpecResponseSchema = z.strictObject({
  spec: SpecSchema,
  /** Latest version of each artifact kind that exists, newest first. */
  artifacts: z.array(ArtifactVersionSchema),
  approvals: z.array(ApprovalSchema),
  open_clarifications: z.array(ClarificationSchema),
  /** Legal next states from here, so the UI never offers an action that would 409. */
  available_transitions: z.array(z.enum(SPEC_STATES)),
});

// --------------------------------------------------------------------------
// Context (brownfield)
// --------------------------------------------------------------------------

export const ScanContextRequestSchema = z.strictObject({
  expected_version: z.number().int().nonnegative(),
  /** Which retrieval strategy to run. Named so the eval harness can drive ablations. */
  strategy: z.enum(RETRIEVAL_STRATEGY_NAMES),
  /** Overrides the env default. Still clamped to the hard ceiling server-side. */
  max_tool_calls: z.number().int().min(1).max(100).nullable(),
});

export type ScanContextRequest = z.infer<typeof ScanContextRequestSchema>;

export const ScanContextResponseSchema = z.strictObject({
  spec: SpecSchema,
  bundle: ContextBundleSchema,
});

export const GetContextResponseSchema = z.strictObject({
  bundle: ContextBundleSchema.nullable(),
});

// --------------------------------------------------------------------------
// Requirements, clarifications
// --------------------------------------------------------------------------

export const DraftRequirementsRequestSchema = z.strictObject({
  expected_version: z.number().int().nonnegative(),
  /**
   * Caller-supplied idempotency key. A retried draft reuses the existing artifact
   * version instead of creating a duplicate.
   */
  idempotency_key: z.string().min(8).max(128),
});

export type DraftRequirementsRequest = z.infer<typeof DraftRequirementsRequestSchema>;

/**
 * Alias: every agent-invoking draft route takes the same two fields, so design and task
 * generation reuse this shape rather than declaring near-identical copies.
 */
export const DraftArtifactRequestSchema = DraftRequirementsRequestSchema;

export type DraftArtifactRequest = DraftRequirementsRequest;

export const DraftArtifactResponseSchema = z.strictObject({
  spec: SpecSchema,
  artifact: ArtifactVersionSchema.nullable(),
  /** Populated when the agent asked questions instead of producing requirements. */
  clarifications: z.array(ClarificationSchema),
});

export const ListClarificationsResponseSchema = z.strictObject({
  clarifications: z.array(ClarificationSchema),
});

export const AnswerClarificationsRequestSchema = z.strictObject({
  expected_version: z.number().int().nonnegative(),
  answers: z
    .array(
      z.strictObject({
        clarification_id: EntityIdSchema,
        answer: z.string().min(1).max(10000),
      }),
    )
    .min(1)
    .max(20),
});

export type AnswerClarificationsRequest = z.infer<typeof AnswerClarificationsRequestSchema>;

// --------------------------------------------------------------------------
// Artifacts, approvals
// --------------------------------------------------------------------------

export const GetArtifactQuerySchema = z.strictObject({
  version: z.coerce.number().int().positive().nullable(),
});

export const GetArtifactResponseSchema = z.strictObject({
  artifact: ArtifactVersionSchema,
  /** Every version of this kind, oldest first, for the version picker. */
  history: z.array(
    z.strictObject({
      id: EntityIdSchema,
      version: z.number().int().positive(),
      content_hash: z.string(),
      created_at: z.iso.datetime(),
      created_by: z.string(),
    }),
  ),
});

export const DiffArtifactQuerySchema = z.strictObject({
  from: z.coerce.number().int().positive(),
  to: z.coerce.number().int().positive(),
});

/** A unified-diff hunk over the rendered markdown, computed server-side. */
export const DiffArtifactResponseSchema = z.strictObject({
  kind: z.enum(ARTIFACT_KINDS),
  from_version: z.number().int().positive(),
  to_version: z.number().int().positive(),
  hunks: z.array(
    z.strictObject({
      from_start: z.number().int().nonnegative(),
      from_lines: z.number().int().nonnegative(),
      to_start: z.number().int().nonnegative(),
      to_lines: z.number().int().nonnegative(),
      lines: z.array(
        z.strictObject({
          op: z.enum(['context', 'add', 'remove']),
          text: z.string(),
        }),
      ),
    }),
  ),
});

/**
 * An approval decision.
 *
 * `content_hash` is mandatory and checked against the artifact version being
 * approved. This is the mechanism behind the governance claim: a reviewer can only
 * approve the bytes they actually saw.
 */
export const DecideArtifactRequestSchema = z
  .strictObject({
    expected_version: z.number().int().nonnegative(),
    content_hash: z.string().regex(/^[0-9a-f]{64}$/, 'content_hash must be SHA-256 hex'),
    decision: z.enum(APPROVAL_DECISIONS),
    comment: z.string().max(10000).nullable(),
  })
  // Sending a document back without saying why gives the agent nothing to revise from,
  // and the redraft would come back the same. The comment is what the agent reads.
  .refine((v) => v.decision === 'approve' || (v.comment ?? '').trim().length > 0, {
    message: 'say what needs to change: a comment is required to reject or request changes',
    path: ['comment'],
  });

export type DecideArtifactRequest = z.infer<typeof DecideArtifactRequestSchema>;

export const DecideArtifactResponseSchema = z.strictObject({
  spec: SpecSchema,
  approval: ApprovalSchema,
  /** Different approvers still needed; 0 once the spec has moved on. */
  approvals_needed: z.number().int().nonnegative(),
});

// --------------------------------------------------------------------------
// Audit, cost, tasks, compliance
// --------------------------------------------------------------------------

export const GetAuditResponseSchema = z.strictObject({
  entries: z.array(AuditEntrySchema),
});

export const GetCostResponseSchema = z.strictObject({
  cost: CostSummarySchema,
});

export const ListTasksResponseSchema = z.strictObject({
  tasks: z.array(TaskRowSchema),
});

export const GetCompliancePackResponseSchema = z.strictObject({
  pack: CompliancePackSchema,
});

export const GetComplianceTraceResponseSchema = z.strictObject({
  coverage: ComplianceCoverageSchema,
});

// --------------------------------------------------------------------------
// Implementation hand-off (used by the MCP server)
// --------------------------------------------------------------------------

export const StartTaskRequestSchema = z.strictObject({
  task_key: TaskIdSchema,
  expected_version: z.number().int().nonnegative(),
});

export const CompleteTaskRequestSchema = z.strictObject({
  task_key: TaskIdSchema,
  expected_version: z.number().int().nonnegative(),
  /** What the implementing agent changed, and how it verified the change. */
  evidence: z.string().min(1).max(10000),
});

// --------------------------------------------------------------------------
// The gate: what the code decided about each task
// --------------------------------------------------------------------------

/** One changed file and whether the scope check counted it inside the task. */
export const ScopeFileSchema = z.strictObject({
  path: z.string().min(1),
  change: z.enum(['added', 'modified', 'deleted', 'renamed']),
  in_scope: z.boolean(),
  /** Why the file was counted in or out, in plain words. */
  reason: z.string(),
});

/** The diff between the commit a task was claimed at and the commit it closed on. */
export const ScopeReportSchema = z.strictObject({
  start_commit: z.string().length(40),
  files: z.array(ScopeFileSchema),
  /** True when the report alone refused the completion. */
  blocked: z.boolean(),
  /** `warn` records out-of-scope files; `strict` refuses them. */
  mode: z.enum(['warn', 'strict']),
});

/** Fail-before: the named tests, run against the code as it was when the task started. */
export const TestProofSchema = z.strictObject({
  start_commit: z.string().length(40),
  command: z.string(),
  exit_code: z.number().int().nullable(),
  /** The same named tests, run again at the gate commit. Must be 0. */
  after_exit_code: z.number().int().nullable(),
  /**
   * True when the named tests failed at the start commit and passed at the gate commit:
   * the evidence that they test the change rather than something already true.
   */
  failed_before: z.boolean(),
  /** Why the proof did not hold, in plain words. Null when it held. */
  reason: z.string().nullable(),
  output_tail: z.string(),
});

/**
 * Something in the change that looks like a credential. The value itself is never stored:
 * only where it is, what kind it looks like, and its first four characters.
 */
export const SecretFindingSchema = z.strictObject({
  path: z.string().min(1),
  line: z.number().int().positive(),
  kind: z.string().min(1),
  preview: z.string().max(16),
});

export type SecretFinding = z.infer<typeof SecretFindingSchema>;

export type ScopeReport = z.infer<typeof ScopeReportSchema>;
export type ScopeFile = z.infer<typeof ScopeFileSchema>;
export type TestProof = z.infer<typeof TestProofSchema>;

export const GateRunSchema = z.strictObject({
  id: EntityIdSchema,
  task_key: TaskIdSchema,
  commit_sha: z.string().length(40),
  command: z.string(),
  exit_code: z.number().int().nullable(),
  passed: z.boolean(),
  duration_ms: z.number().int().nonnegative(),
  test_refs: z.array(z.strictObject({ criterion_id: z.string(), test_ref: z.string() })),
  output_tail: z.string(),
  requested_by: z.string(),
  created_at: z.iso.datetime(),
  scope: ScopeReportSchema.nullable(),
  proof: TestProofSchema.nullable(),
  /** Lines added since the task's start that look like credentials. Null when not checked. */
  secrets: z.array(SecretFindingSchema).nullable(),
});

export type GateRunView = z.infer<typeof GateRunSchema>;

export const GATE_STAGES = [
  'context',
  'requirements',
  'design',
  'tasks',
  'implement',
  'verified',
] as const;

export const GateStageSchema = z.strictObject({
  key: z.enum(GATE_STAGES),
  label: z.string(),
  state: z.enum(['done', 'current', 'upcoming', 'skipped', 'failed']),
  /** Who signed this stage off, from the approvals record. Null when nobody needed to. */
  approved_by: z.string().nullable(),
  approved_at: z.iso.datetime().nullable(),
  /** The content hash the approval is bound to, when there is one. */
  content_hash: z.string().nullable(),
});

export const GateTaskSchema = z.strictObject({
  task_key: TaskIdSchema,
  title: z.string(),
  status: z.enum(TASK_STATUSES),
  verifies: z.array(z.string()),
  start_commit: z.string().length(40).nullable(),
  runs: z.array(GateRunSchema),
});

export const GetSpecGateResponseSchema = z.strictObject({
  spec_id: EntityIdSchema,
  status: z.enum(SPEC_STATES),
  stages: z.array(GateStageSchema),
  tasks: z.array(GateTaskSchema),
});

export type GetSpecGateResponse = z.infer<typeof GetSpecGateResponseSchema>;

// --------------------------------------------------------------------------
// Overview: what the code decided, across every spec
// --------------------------------------------------------------------------

/**
 * The numbers the workspace home shows. Every one is counted from the append-only
 * records (audit log, approvals, test-gate runs, evidence, LLM calls), never estimated.
 */
export const OverviewResponseSchema = z.strictObject({
  specs: z.strictObject({
    total: z.number().int().nonnegative(),
    /** Specs waiting on a human decision right now. */
    awaiting_you: z.number().int().nonnegative(),
    implementing: z.number().int().nonnegative(),
    done: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
  }),
  approvals: z.strictObject({
    /** Decisions recorded by people. */
    human: z.number().int().nonnegative(),
    /** Decisions recorded by anything that is not a person. Always 0: the schema refuses it. */
    non_human: z.number().int().nonnegative(),
  }),
  tasks: z.strictObject({
    total: z.number().int().nonnegative(),
    verified: z.number().int().nonnegative(),
  }),
  gate: z.strictObject({
    runs: z.number().int().nonnegative(),
    /** Runs that refused a completion, by the first check that refused it. */
    refused: z.strictObject({
      tests: z.number().int().nonnegative(),
      proof: z.number().int().nonnegative(),
      scope: z.number().int().nonnegative(),
      secrets: z.number().int().nonnegative(),
    }),
  }),
  grounding: z.strictObject({
    claims: z.number().int().nonnegative(),
    unverified: z.number().int().nonnegative(),
    unverified_rate: z.number().min(0).max(1),
  }),
  spend_usd: z.number().nonnegative(),
  /** Audit entries across all specs, the size of the record. */
  audit_entries: z.number().int().nonnegative(),
});

export type OverviewResponse = z.infer<typeof OverviewResponseSchema>;

/**
 * A spec's receipt: everything that decided it, in one document, with a hash over it.
 *
 * Downloaded as JSON. `sha256` is computed over the canonical JSON of every other field,
 * so anyone holding the file can check it was not edited after export.
 */
export const EvidenceBundleSchema = z.strictObject({
  format: z.literal('agentforge.evidence/v1'),
  exported_at: z.iso.datetime(),
  spec: SpecSchema,
  artifacts: z.array(ArtifactVersionSchema),
  approvals: z.array(ApprovalSchema),
  audit: z.array(AuditEntrySchema),
  tasks: z.array(TaskRowSchema),
  gate: GetSpecGateResponseSchema,
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});

export type EvidenceBundle = z.infer<typeof EvidenceBundleSchema>;

// --------------------------------------------------------------------------
// Server-sent events
// --------------------------------------------------------------------------

/**
 * Events streamed while an agent works.
 *
 * The UI shows drafts as they arrive; `done` and `error` are terminal. Streaming is
 * purely a UX affordance and costs nothing extra — batching is the only cost lever.
 */
export const StreamEventSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('state'), state: z.enum(SPEC_STATES) }),
  z.strictObject({ type: z.literal('token'), text: z.string() }),
  z.strictObject({
    type: z.literal('tool_call'),
    name: z.string(),
    /** 1-based index against the configured ceiling, so the UI can show a budget bar. */
    index: z.number().int().positive(),
    budget: z.number().int().positive(),
  }),
  z.strictObject({ type: z.literal('cost'), cost_usd: z.number().nonnegative() }),
  z.strictObject({ type: z.literal('done'), artifact_id: EntityIdSchema.nullable() }),
  z.strictObject({
    type: z.literal('error'),
    code: z.string(),
    message: z.string(),
  }),
]);

export type StreamEvent = z.infer<typeof StreamEventSchema>;

// --------------------------------------------------------------------------
// The CI gate: tests run in the team's own CI, not on this server
// --------------------------------------------------------------------------

/** `owner/name` on GitHub. */
export const GithubRepoSchema = z
  .string()
  .regex(/^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/, 'a GitHub repository as owner/name');

export const LinkGithubRepoRequestSchema = z.strictObject({
  /** Null unlinks the spec. */
  github_repo: GithubRepoSchema.nullable(),
});
export const LinkGithubRepoResponseSchema = z.strictObject({ spec: SpecSchema });

/**
 * A completion an agent asked for, waiting for the repository's CI to run its tests.
 *
 * Carries what the runner needs and nothing it could use to widen the check: the commit
 * the agent named, the test per criterion, and the files the scope check counts in.
 */
export const CiClaimSchema = z.strictObject({
  id: EntityIdSchema,
  spec_id: EntityIdSchema,
  task_key: TaskIdSchema,
  commit: z.string().regex(/^[0-9a-f]{7,40}$/),
  /**
   * HEAD when the task was claimed, if the server could read it (a local session). Null
   * for a remote session: the runner then starts from the merge base with the default
   * branch, which it computes itself rather than taking from the agent.
   */
  start_commit: z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .nullable(),
  tests: z.array(z.strictObject({ criterion_id: z.string().min(1), test_ref: z.string().min(1) })),
  cited_files: z.array(z.string()),
  earlier_files: z.array(z.string()),
  created_at: z.iso.datetime(),
});
export type CiClaim = z.infer<typeof CiClaimSchema>;

export const ListCiClaimsResponseSchema = z.strictObject({
  repository: GithubRepoSchema,
  claims: z.array(CiClaimSchema),
});

/** What the runner found, in the same shape the local gate records. */
export const CiResultRequestSchema = z.strictObject({
  commit: z.string().regex(/^[0-9a-f]{40}$/),
  command: z.string().min(1).max(2000),
  exit_code: z.number().int().nullable(),
  passed: z.boolean(),
  output_tail: z.string().max(20000),
  duration_ms: z.number().int().nonnegative(),
  scope: ScopeReportSchema.nullable(),
  proof: TestProofSchema.nullable(),
  secrets: z.array(SecretFindingSchema).nullable(),
});
export type CiResultRequest = z.infer<typeof CiResultRequestSchema>;

export const CiResultResponseSchema = z.strictObject({
  status: z.enum(['passed', 'refused']),
  /** Why it was refused, in plain words; null when it passed. */
  reason: z.string().nullable(),
  spec_completed: z.boolean(),
});

// --------------------------------------------------------------------------
// Team
// --------------------------------------------------------------------------

export const TeamMemberSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string(),
  email: z.string().min(1),
  role: z.enum(TEAM_ROLES),
  joined_at: z.iso.datetime(),
});

export type TeamMember = z.infer<typeof TeamMemberSchema>;

export const GetTeamResponseSchema = z.strictObject({
  members: z.array(TeamMemberSchema),
  /** The signed-in person's own user id, so a screen can mark "you". */
  you: z.string().min(1),
  /** Different approvers a new spec needs on this server. */
  required_approvals: z.number().int().min(1).max(5),
  /** How a new person gets in: `invite` (the default) or `open` (as a viewer). */
  sign_up: z.enum(['invite', 'open']),
});

export const SetMemberRoleRequestSchema = z.strictObject({ role: z.enum(TEAM_ROLES) });
export const SetMemberRoleResponseSchema = z.strictObject({ member: TeamMemberSchema });
export const RemoveMemberResponseSchema = z.strictObject({ removed: z.string().min(1) });

// --------------------------------------------------------------------------
// Route manifest
// --------------------------------------------------------------------------

/**
 * Every route, its method, and its schemas.
 *
 * The CI contract-conformance check walks this manifest, so a route added without a
 * schema, or a schema added without a route, fails the build rather than drifting.
 */
export const ROUTES = {
  createSpec: { method: 'POST', path: '/api/specs' },
  listSpecs: { method: 'GET', path: '/api/specs' },
  getSpec: { method: 'GET', path: '/api/specs/:id' },
  scanContext: { method: 'POST', path: '/api/specs/:id/context/scan' },
  getContext: { method: 'GET', path: '/api/specs/:id/context' },
  draftRequirements: { method: 'POST', path: '/api/specs/:id/requirements/draft' },
  listClarifications: { method: 'GET', path: '/api/specs/:id/clarifications' },
  answerClarifications: { method: 'POST', path: '/api/specs/:id/clarifications/answer' },
  draftDesign: { method: 'POST', path: '/api/specs/:id/design/draft' },
  generateTasks: { method: 'POST', path: '/api/specs/:id/tasks/generate' },
  getArtifact: { method: 'GET', path: '/api/specs/:id/artifacts/:kind' },
  diffArtifact: { method: 'GET', path: '/api/specs/:id/artifacts/:kind/diff' },
  decideArtifact: { method: 'POST', path: '/api/specs/:id/artifacts/:kind/decide' },
  getAudit: { method: 'GET', path: '/api/specs/:id/audit' },
  getCost: { method: 'GET', path: '/api/specs/:id/cost' },
  listTasks: { method: 'GET', path: '/api/specs/:id/tasks' },
  getGate: { method: 'GET', path: '/api/specs/:id/gate' },
  getEvidence: { method: 'GET', path: '/api/specs/:id/evidence' },
  getSpecLock: { method: 'GET', path: '/api/specs/:id/lock' },
  getDrift: { method: 'GET', path: '/api/specs/:id/drift' },
  getOverview: { method: 'GET', path: '/api/overview' },
  linkGithubRepo: { method: 'POST', path: '/api/specs/:id/github' },
  listCiClaims: { method: 'GET', path: '/api/ci/claims' },
  postCiResult: { method: 'POST', path: '/api/ci/claims/:claimId/result' },
  getTeam: { method: 'GET', path: '/api/team' },
  setMemberRole: { method: 'POST', path: '/api/team/:userId/role' },
  removeMember: { method: 'POST', path: '/api/team/:userId/remove' },
  getCompliancePack: { method: 'GET', path: '/api/compliance/pack' },
  getComplianceTrace: { method: 'GET', path: '/api/specs/:id/compliance/trace' },
  stream: { method: 'GET', path: '/api/specs/:id/stream' },
} as const satisfies Record<string, { method: 'GET' | 'POST'; path: string }>;

export type RouteName = keyof typeof ROUTES;
