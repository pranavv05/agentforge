/**
 * `@agentforge/orchestrator` — the deterministic state machine.
 *
 * This package is the governance differentiator: stage transitions are owned here,
 * approvals bind to content hashes, and every move lands in an append-only audit log.
 * Agents call into it to write proposals; they never move a spec themselves.
 */

export {
  TRANSITION_RULES,
  ARTIFACT_FOR_STATE,
  GUARDS,
  findRule,
  nextStates,
  type GuardName,
  type TransitionRule,
} from './transitions.ts';

export {
  appendAudit,
  requireSpec,
  transition,
  transitionInTx,
  type TransitionInput,
  type TransitionResult,
} from './transition.ts';

export {
  ALLOWED_WRITE_STATES,
  findArtifactByIdempotencyKey,
  getArtifactVersion,
  getHeadArtifact,
  listArtifactVersions,
  listHeadArtifacts,
  writeArtifact,
  type WriteArtifactInput,
  type WriteArtifactResult,
} from './artifacts.ts';

export {
  createSpec,
  getSpec,
  listSpecs,
  requireSpecById,
  type CreateSpecInput,
  type ListSpecsResult,
} from './specs.ts';

export {
  approvalProgress,
  decideArtifact,
  latestApproval,
  listApprovals,
  type ApprovalProgress,
  type DecideArtifactInput,
  type DecideArtifactResult,
} from './approvals.ts';

export {
  CACHE_WRITE_MULTIPLIER,
  MODEL_PRICING,
  assertWithinBudget,
  budgetCapUsd,
  computeCost,
  getCostSummary,
  recordLlmCall,
  spentOnSpec,
  type CacheTtl,
  type ModelPricing,
  type RecordLlmCallInput,
  type TokenUsage,
} from './cost.ts';

export { listAuditEntries, listAuditEntriesByCorrelation } from './audit.ts';

export {
  buildContextBundle,
  evidenceStats,
  listEvidence,
  listVerifiedEvidence,
  replaceEvidence,
  type EvidenceInput,
  type EvidenceStats,
} from './evidence.ts';

export {
  answerClarifications,
  askClarifications,
  latestAnsweredRound,
  listClarifications,
  listOpenClarifications,
  nextRound,
  type ClarificationAnswer,
  type ClarificationView,
} from './clarifications.ts';

export {
  getTask,
  listTasks,
  nextAvailableTask,
  syncTasks,
  tasksWithMissingDependencies,
} from './tasks.ts';

export {
  blockTask,
  completeTask,
  releaseTask,
  startTask,
  type BlockTaskInput,
  type CompleteTaskInput,
  type CompleteTaskResult,
  type ReleaseTaskInput,
  type StartTaskInput,
} from './task-lifecycle.ts';

export {
  DEFAULT_TEST_TIMEOUT_MS,
  assertSafeTestPath,
  buildScopeReport,
  createGitTestGate,
  defaultFileCommand,
  gateAllows,
  isTestPath,
  findSecret,
  runFailBeforeProof,
  runNamedTests,
  scanAddedSecrets,
  testFileOf,
  type GateRequest,
  type GateRun,
  type GitTestGateOptions,
  type TestGate,
  type TestRef,
} from './test-gate.ts';

export {
  listTestRuns,
  recordTestRunInTx,
  testRefsForSpec,
  type RecordTestRunInput,
  type TestRunView,
} from './test-runs.ts';

export { distinctApprovers, headArtifact, runGuards, type GuardContext } from './guards.ts';
export { newId, type IdPrefix } from './ids.ts';
export { logger, newCorrelationId, runLogger } from './logger.ts';
export type { Actor, ArtifactRow, SpecRow, Tx } from './types.ts';

export { getSpecGate } from './gate-view.ts';

export { awaitsHuman, getOverview, refusedBy } from './overview.ts';

export {
  allowedRepoRoots,
  assertRepoPathAllowed,
  checkoutParent,
  containingRoot,
} from './repo-roots.ts';

export {
  buildSpecLock,
  serializeSpecLock,
  writeSpecLockFiles,
  type BuildSpecLockInput,
} from './spec-lock.ts';
export {
  defaultSigningKeyPath,
  keyIdOf,
  loadOrCreateSigner,
  signLockBody,
  verifySpecLock,
  type LockSigner,
  type LockVerdict,
} from './spec-lock-sign.ts';
export { checkPullRequest, renderSpecCheck, type SpecCheckOptions } from './spec-check.ts';

export {
  DRIFT_STATUSES,
  DriftFindingSchema,
  checkDrift,
  driftInputFromDb,
  driftInputFromLock,
  latestDriftCheck,
  recordDriftCheck,
  renderDrift,
  type DriftCheckRow,
  type DriftFinding,
  type DriftInput,
  type DriftReport,
  type DriftStatus,
} from './drift.ts';

export {
  claimCiCompletion,
  linkGithubRepo,
  pendingCiClaims,
  resolveCiClaim,
  type CiClaimRow,
  type ClaimCiCompletionInput,
  type ResolveCiClaimResult,
} from './ci-gate.ts';

export { checkCiClaims, type CiCheck, type CiRunnerOptions } from './ci-runner.ts';
