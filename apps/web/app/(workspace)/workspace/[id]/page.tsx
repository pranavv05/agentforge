import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getDb } from '@agentforge/db';
import {
  approvalProgress,
  evidenceStats,
  listEvidence,
  listTasks,
  getArtifactVersion,
  getCostSummary,
  getHeadArtifact,
  getSpec,
  getSpecGate,
  latestDriftCheck,
  listArtifactVersions,
  listAuditEntries,
} from '@agentforge/orchestrator';
import {
  APPROVAL_STATE_FOR_ARTIFACT,
  GetCompliancePackResponseSchema,
  GetComplianceTraceResponseSchema,
  GetSpecGateResponseSchema,
  isArtifactKind,
  isAwaitingHuman,
  type ArtifactKind,
  roleAllows,
} from '@agentforge/contract';
import { headers } from 'next/headers';
import { getAuth } from '@/lib/auth';
import { roleOf } from '@/lib/actor';
import { buildThread } from '@/lib/thread';
import { diffLines } from '@/lib/diff';
import { Thread } from '@/components/workspace/thread';
import { DocumentPane } from '@/components/workspace/document-pane';
import { ThreadFooter } from '@/components/workspace/thread-footer';
import { runActivity } from '@/lib/activity';
import { ThreadHeader } from '@/components/workspace/thread-header';
import { StageStepper } from '@/components/workspace/stage-stepper';
import { GatePane } from '@/components/workspace/gate-panel';
import { labelFor } from '@/components/workspace/status';
import { RecordPane } from '@/components/workspace/record-pane';
import { AuditView } from '@/components/workspace/audit-view';
import { TraceView } from '@/components/workspace/trace-view';
import { ErrorNote } from '@/components/workspace/error-note';
import { presentAuditEntry } from '@/lib/present';
import { GET as traceRoute } from '@/app/api/specs/[id]/compliance/trace/route';
import { GET as packRoute } from '@/app/api/compliance/pack/route';
import { readRoute } from './read-route';

/**
 * One thread.
 *
 * The conversation on the left, and — when an artifact is open via `?doc=` — the
 * document pane on the right. `?doc=gate` opens the gate record in the same place: what
 * code decided about each task, which is the other half of the story the documents tell. Which document is open lives in the URL rather than in
 * component state, so a reviewer can link a colleague straight to the thing they want
 * looked at, and the back button does what it should.
 */

export const dynamic = 'force-dynamic';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const spec = getSpec(getDb(), id);
  // A missing spec renders the not-found screen, so the tab should say so rather than
  // calling an error page "Thread".
  return { title: spec?.title ?? 'Spec not found' };
}

export default async function ThreadPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ doc?: string; v?: string; changes?: string }>;
}) {
  const { id } = await params;
  const { doc, v, changes } = await searchParams;

  const db = getDb();
  const spec = getSpec(db, id);
  if (spec === undefined) notFound();

  // The layout has already sent anyone without a session to sign in.
  const session = await getAuth().api.getSession({ headers: await headers() });
  const you = session?.user.email ?? null;
  const role = session === null ? 'viewer' : roleOf(session.user.id);
  const canApprove = roleAllows(role, 'approve');
  const canWrite = roleAllows(role, 'write');

  const items = buildThread(db, id);
  const cost = getCostSummary(db, id);
  const evidence = evidenceStats(db, id);

  // Which artifact the pane is showing, if any.
  const openKind: ArtifactKind | null = doc !== undefined && isArtifactKind(doc) ? doc : null;
  const showGate = doc === 'gate';
  const record = doc === 'audit' || doc === 'trace' ? doc : null;

  // The same read model `GET /api/specs/:id/gate` serves, parsed with the same schema, so
  // the stage strip and the first paint of the gate record cannot disagree with the route
  // the gate pane then polls.
  const gate = GetSpecGateResponseSchema.parse(getSpecGate(db, id));
  const available = new Set<ArtifactKind | 'gate'>(
    items.flatMap((item) => (item.type === 'artifact' ? [item.kind] : [])),
  );
  if (gate.tasks.length > 0) available.add('gate');

  const paneData = (() => {
    if (openKind === null) return null;

    const versions = listArtifactVersions(db, id, openKind);
    if (versions.length === 0) return null;

    const head = getHeadArtifact(db, id, openKind);
    if (head === undefined) return null;

    const requested = v === undefined ? Number.NaN : Number(v);
    const artifact = Number.isNaN(requested)
      ? head
      : (getArtifactVersion(db, id, openKind, requested) ?? head);

    // The gate comes from the contract's own table, not a list written here: a pane that
    // offered an approve button in a state the orchestrator refuses would teach a
    // reviewer that the interface does not know the rules.
    const gateState = APPROVAL_STATE_FOR_ARTIFACT[openKind];

    // The version before this one, diffed only when the reader asked for the changes. The
    // same pure function the diff route serves, over the stored rendered markdown.
    const previous =
      changes === undefined
        ? undefined
        : getArtifactVersion(db, id, openKind, artifact.version - 1);
    const diff =
      previous === undefined
        ? null
        : {
            fromVersion: previous.version,
            toVersion: artifact.version,
            fromHash: previous.contentHash,
            toHash: artifact.contentHash,
            hunks: diffLines(previous.contentMd, artifact.contentMd),
          };

    return {
      kind: openKind,
      contentMd: artifact.contentMd,
      contentHash: artifact.contentHash,
      version: artifact.version,
      versions: versions.map((row) => ({
        version: row.version,
        contentHash: row.contentHash,
      })),
      isHead: artifact.version === head.version,
      atGate: gateState !== null && spec.status === gateState,
      diff,
    };
  })();

  return (
    <main
      id="main"
      tabIndex={-1}
      className={`stage${paneData === null && !showGate && record === null ? '' : ' stage--split'}${showGate || record !== null ? ' stage--gate' : ''}`}
    >
      <section className="thread" aria-label="Conversation">
        <ThreadHeader
          title={spec.title}
          status={spec.status}
          mode={spec.mode}
          costUsd={cost.total_cost_usd}
          calls={cost.call_count}
          unverifiedRate={evidence.total === 0 ? null : evidence.unverifiedClaimRate}
          specId={id}
          gateTasks={gate.tasks.length}
          gateVerified={gate.tasks.filter((task) => task.status === 'completed').length}
          gateOpen={showGate}
          view={doc ?? null}
          drift={latestDriftCheck(db, id)}
          githubRepo={spec.githubRepo}
          canWrite={canWrite}
        >
          <StageStepper
            specId={id}
            stages={gate.stages}
            available={available}
            awaiting={isAwaitingHuman(spec.status)}
            currentLabel={labelFor(spec.status)}
          />
        </ThreadHeader>

        <div className="thread__scroll">
          <Thread
            items={items}
            specId={id}
            specVersion={spec.version}
            openKind={openKind}
            canAnswer={spec.status === 'REQ_AWAITING_CLARIFICATION'}
          />
        </div>

        <ThreadFooter
          specId={id}
          status={spec.status}
          specVersion={spec.version}
          mode={spec.mode}
          activity={runActivity(db, id, spec.status, items)}
          openQuestions={items.filter((i) => i.type === 'question' && i.answer === null).length}
        />
      </section>

      {showGate && (
        <GatePane
          specId={id}
          initial={gate}
          live={spec.status === 'IMPLEMENTING' || spec.status === 'READY_FOR_IMPLEMENTATION'}
          remote={{
            // Only whether it is on; the token itself never reaches the page.
            enabled: (process.env['SDD_MCP_TOKEN']?.trim().length ?? 0) >= 32,
            origin: process.env['BETTER_AUTH_URL'] ?? 'http://localhost:3000',
          }}
        />
      )}

      {record === 'audit' && (
        <RecordPane specId={id} name="Audit log">
          <AuditView entries={listAuditEntries(db, id).map(presentAuditEntry)} />
        </RecordPane>
      )}

      {record === 'trace' && <TracePane specId={id} />}

      {paneData !== null && !showGate && (
        <DocumentPane
          specId={id}
          kind={paneData.kind}
          contentMd={paneData.contentMd}
          contentHash={paneData.contentHash}
          version={paneData.version}
          versions={paneData.versions}
          isHead={paneData.isHead}
          atGate={paneData.atGate}
          specVersion={spec.version}
          specStatus={spec.status}
          evidence={openKind === 'context' ? listEvidence(db, id) : []}
          tasks={openKind === 'tasks' ? listTasks(db, id) : []}
          diff={paneData.diff}
          approval={(() => {
            const progress = approvalProgress(db, id, paneData.kind);
            return {
              required: progress.required,
              approvers: progress.approvers,
              you,
              canApprove,
            };
          })()}
        />
      )}
    </main>
  );
}

/**
 * The trace matrix, read through its own route so the page shows exactly what
 * `GET /api/specs/:id/compliance/trace` serves. The pack's rule titles are read the same
 * way; without them the matrix still renders, by rule key.
 */
async function TracePane({ specId }: { specId: string }) {
  const [trace, pack] = await Promise.all([
    readRoute(
      traceRoute,
      `/api/specs/${specId}/compliance/trace`,
      { id: specId },
      GetComplianceTraceResponseSchema,
    ),
    readRoute(packRoute, '/api/compliance/pack', {}, GetCompliancePackResponseSchema),
  ]);

  const titles = new Map(
    pack.ok ? pack.data.pack.rules.map((rule) => [rule.key, rule.title] as const) : [],
  );

  return (
    <RecordPane specId={specId} name="Trace matrix">
      {trace.ok ? (
        <TraceView coverage={trace.data.coverage} ruleTitles={titles} />
      ) : (
        <ErrorNote
          className="pane__error"
          error={{
            message: `The trace could not be read (${trace.code}): ${trace.message}`,
            action: 'reload',
            reference: null,
          }}
        />
      )}
    </RecordPane>
  );
}
