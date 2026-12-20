import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SpecState } from '@agentforge/contract';

/**
 * The audit timeline and the trace matrix, end to end through their routes.
 *
 * A spec is driven through a requirements gate the way the product drives it (an agent
 * writes, the orchestrator transitions, a person sends v1 back and approves v2), then the
 * real routes are read with a real session and their answers rendered with the real
 * views. The headline sentences are claims about the record, so they are asserted against
 * a record whose contents are known, not against hand-made props alone.
 */

const dir = mkdtempSync(join(tmpdir(), 'agentforge-records-'));
process.env['SDD_DB_PATH'] = join(dir, 'records.db');

const { getDb, closeDb } = await import('@agentforge/db');
const { createSpec, decideArtifact, getHeadArtifact, getSpec, transition, writeArtifact } =
  await import('@agentforge/orchestrator');
const { renderRequirements } = await import('@agentforge/agents');
const contract = await import('@agentforge/contract');
const auditRoute = await import('@/app/api/specs/[id]/audit/route');
const traceRoute = await import('@/app/api/specs/[id]/compliance/trace/route');
const { AuditView } = await import('@/components/workspace/audit-view');
const { TraceView } = await import('@/components/workspace/trace-view');
const audit = await import('@/components/workspace/audit-model');
const trace = await import('@/components/workspace/trace-model');

const ACTOR = { id: 'reviewer@example.com', type: 'human' } as const;
const AGENT = { id: 'requirement-agent', type: 'agent' } as const;
const SYSTEM = { id: 'orchestrator', type: 'orchestrator' } as const;

const { req } = await (await import('./session')).createTestSession(ACTOR.id);

// `readRoute` reads the reader's cookies through next/headers; here they are the session's.
let cookie = '';
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers({ cookie })),
}));
const { readRoute } = await import('@/app/(workspace)/workspace/[id]/read-route');

const requirements = (summary: string) =>
  contract.RequirementsProposalSchema.parse({
    feature_summary: summary,
    requirements: [
      {
        id: 'REQ-001',
        ears_pattern: 'event_driven',
        ears_statement: 'When a user exports an invoice, the system shall emit GST JSON.',
        rationale: 'Needed for IRP upload.',
        priority: 'must',
        acceptance_criteria: [
          {
            id: 'AC-001',
            given: 'a finalised invoice',
            when: 'the user exports it',
            then: 'all mandatory fields are present',
            compliance_rule_key: null,
          },
        ],
        source_refs: [],
        compliance_refs: [],
      },
    ],
    clarification_questions: [],
    non_goals: [],
  });

let specId = '';

function version(): number {
  const spec = getSpec(getDb(), specId);
  if (spec === undefined) throw new Error('spec vanished');
  return spec.version;
}

beforeAll(() => {
  const db = getDb();
  specId = createSpec(db, {
    title: 'GST invoice export',
    description: 'Export a finalised invoice as GST e-invoice JSON.',
    mode: 'greenfield',
    repo_path: null,
    actor: ACTOR,
  }).id;

  const draft = (summary: string): void => {
    const payload = requirements(summary);
    writeArtifact(db, {
      specId,
      kind: 'requirements',
      payload,
      contentMd: renderRequirements('GST invoice export', payload),
      actor: AGENT,
    });
    transition(db, {
      specId,
      from: 'REQ_DRAFTING',
      to: 'REQ_AWAITING_APPROVAL',
      actor: SYSTEM,
      expectedVersion: version(),
    });
  };

  transition(db, {
    specId,
    from: 'CREATED',
    to: 'REQ_DRAFTING',
    actor: SYSTEM,
    expectedVersion: version(),
  });
  draft('Export invoices as GST JSON.');

  const v1 = getHeadArtifact(db, specId, 'requirements');
  if (v1 === undefined) throw new Error('expected v1');
  decideArtifact(db, {
    specId,
    kind: 'requirements',
    contentHash: v1.contentHash,
    decision: 'request_changes',
    comment: 'Add the TDS case.',
    actor: ACTOR,
    expectedVersion: version(),
  });

  draft('Export invoices as GST JSON, including the TDS case.');
  const v2 = getHeadArtifact(db, specId, 'requirements');
  if (v2 === undefined) throw new Error('expected v2');
  decideArtifact(db, {
    specId,
    kind: 'requirements',
    contentHash: v2.contentHash,
    decision: 'approve',
    comment: null,
    actor: ACTOR,
    expectedVersion: version(),
  });

  cookie = req('/').headers.get('cookie') ?? '';
});

afterAll(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

async function readAudit() {
  const response = await auditRoute.GET(req(`/api/specs/${specId}/audit`), {
    params: Promise.resolve({ id: specId }),
  });
  expect(response.status).toBe(200);
  return contract.GetAuditResponseSchema.parse(await response.json()).entries;
}

describe('the audit timeline, from the route', () => {
  it('says how many approvals there were and that people made them', async () => {
    const entries = await readAudit();
    const html = renderToStaticMarkup(createElement(AuditView, { entries }));

    expect(html).toContain('1 approval, by a person.');
    expect(html).toContain('the log refuses edits');
  });

  it('shows every entry, in order, with its actor type, time in UTC and correlation id', async () => {
    const entries = await readAudit();
    const html = renderToStaticMarkup(createElement(AuditView, { entries }));

    expect(html.match(/class="tl__item /g)).toHaveLength(entries.length);
    for (const entry of entries) {
      expect(html).toContain(entry.correlation_id);
      expect(html).toContain(audit.formatAuditTime(entry.created_at));
    }
    expect(html).toContain('class="actor actor--human">Person');
    expect(html).toContain('class="actor actor--orchestrator">Orchestrator');
  });

  it('colours only decisions: green for the approval, amber for the send-back, grey otherwise', async () => {
    const entries = await readAudit();
    const html = renderToStaticMarkup(createElement(AuditView, { entries }));

    expect(html.match(/tl__item--pass/g)).toHaveLength(1);
    expect(html.match(/tl__item--warn/g)).toHaveLength(1);
    expect(html).not.toContain('tl__item--fail');
    expect(html.match(/tl__item--none/g)).toHaveLength(entries.length - 2);
  });
});

describe('the audit model', () => {
  const state = (value: string): SpecState => {
    if (!contract.isSpecState(value)) throw new Error(value);
    return value;
  };
  const entry = (from: string | null, to: string) => ({
    from_state: from === null ? null : state(from),
    to_state: state(to),
  });

  it('recognises each gate’s approval edge and nothing else', () => {
    expect(audit.isApproval(entry('REQ_AWAITING_APPROVAL', 'REQ_APPROVED'))).toBe(true);
    expect(audit.isApproval(entry('DESIGN_AWAITING_APPROVAL', 'DESIGN_APPROVED'))).toBe(true);
    expect(audit.isApproval(entry('TASKS_GENERATED', 'READY_FOR_IMPLEMENTATION'))).toBe(true);
    expect(audit.isApproval(entry('REQ_APPROVED', 'DESIGN_DRAFTING'))).toBe(false);
    expect(audit.isApproval(entry(null, 'CREATED'))).toBe(false);
    expect(audit.entryVerdict(entry('DESIGN_AWAITING_APPROVAL', 'FAILED'))).toBe('fail');
  });

  it('never says “all by people” when one approval was not', () => {
    const base = { entries: 3, byActor: { human: 2, agent: 1, orchestrator: 0, system: 0 } };
    expect(audit.approvalsHeadline({ ...base, approvals: 3, approvalsByPeople: 3 })).toBe(
      '3 approvals, all by people',
    );
    expect(audit.approvalsHeadline({ ...base, approvals: 3, approvalsByPeople: 2 })).toBe(
      '3 approvals: 2 by people, 1 not',
    );
    expect(audit.approvalsHeadline({ ...base, approvals: 0, approvalsByPeople: 0 })).toBe(
      'No approvals yet',
    );
  });

  it('formats time in UTC with seconds, and leaves a bad value as it is', () => {
    expect(audit.formatAuditTime('2026-12-20T14:03:07.120Z')).toBe('2026-12-20 14:03:07 UTC');
    expect(audit.formatAuditTime('not a time')).toBe('not a time');
  });
});

describe('the trace matrix, from the route', () => {
  it('reads through the page’s in-process route reader, parsed by the contract', async () => {
    const result = await readRoute(
      traceRoute.GET,
      `/api/specs/${specId}/compliance/trace`,
      { id: specId },
      contract.GetComplianceTraceResponseSchema,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const coverage = result.data.coverage;
    const html = renderToStaticMarkup(createElement(TraceView, { coverage }));

    expect(html).toContain(`${trace.coverageHeadline(coverage)}.`);
    // A gap is grey and says so; nothing is red, because no check refused anything.
    if (coverage.traces.some((t) => t.task_id === null)) expect(html).toContain('Not covered');
    expect(html).not.toContain('--fail');
    // Tests appear only once they passed the gate, and none has run here.
    expect(html).not.toContain('tmx__cell--test');
  });

  it('answers a missing spec as an error, not as an empty matrix', async () => {
    const result = await readRoute(
      traceRoute.GET,
      '/api/specs/spec_nope/compliance/trace',
      { id: 'spec_nope' },
      contract.GetComplianceTraceResponseSchema,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('NOT_FOUND');
  });
});

describe('the trace model', () => {
  const row = (rule: string, task: string | null, test: string | null) => ({
    rule_key: rule,
    requirement_id: 'REQ-001',
    acceptance_criterion_id: 'AC-001',
    design_section_id: null,
    task_id: task,
    test_ref: test,
  });

  it('groups rows by rule in order of first appearance', () => {
    const groups = trace.groupByRule([
      row('GST-002', null, null),
      row('GST-001', null, null),
      row('GST-002', 'TASK-001', null),
    ]);
    expect(groups.map((g) => [g.ruleKey, g.rows.length])).toEqual([
      ['GST-002', 2],
      ['GST-001', 1],
    ]);
  });

  it('measures how far a chain reaches', () => {
    expect(trace.reach(row('GST-001', null, null))).toBe(1);
    expect(trace.reach(row('GST-001', 'TASK-001', 'a.test.ts > b'))).toBe(4);
  });

  it('says plainly when there is no pack, or no rule applies', () => {
    const empty = {
      pack_version: '0.0.0',
      applicable_rules: 0,
      traced_to_requirement: 0,
      traced_to_design: 0,
      traced_to_task: 0,
      traced_to_test: 0,
      coverage_rate: 0,
      traces: [],
      violations: [],
    };
    expect(trace.coverageHeadline(empty)).toContain('No compliance pack');
    expect(trace.coverageHeadline({ ...empty, pack_version: '1.0.0' })).toContain('No rule');
    expect(
      trace.coverageHeadline({
        ...empty,
        pack_version: '1.0.0',
        applicable_rules: 1,
        traced_to_task: 1,
      }),
    ).toBe('1 of 1 rule reaches a task');
  });

  it('makes only a blocking violation red', () => {
    expect(trace.severityVerdict('blocking')).toBe('fail');
    expect(trace.severityVerdict('warning')).toBe('warn');
    expect(trace.severityVerdict('advisory')).toBe('warn');
  });

  it('draws a passing test green and a gap grey', () => {
    const coverage = {
      pack_version: '1.0.0',
      applicable_rules: 2,
      traced_to_requirement: 2,
      traced_to_design: 0,
      traced_to_task: 1,
      traced_to_test: 1,
      coverage_rate: 0.5,
      traces: [
        row('GST-001', 'TASK-001', 'test/gst.test.ts > rejects a missing IRN'),
        row('GST-002', null, null),
      ],
      violations: [],
    };
    const html = renderToStaticMarkup(
      createElement(TraceView, {
        coverage,
        ruleTitles: new Map([['GST-001', 'Supplier identified']]),
      }),
    );
    expect(html).toContain('glyph--pass');
    expect(html).toContain('test/gst.test.ts');
    expect(html).toContain('rejects a missing IRN');
    expect(html).toContain('Supplier identified');
    expect(html).toContain('50%');
    expect(html).toContain('Not covered');
    expect(html).not.toContain('glyph--fail');
  });
});
