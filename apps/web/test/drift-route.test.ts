import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { DriftBadge } from '@/components/workspace/thread-header';

/**
 * Drift watch in the app: the route that reports the latest check, and the header chip
 * that says whether the approved spec still holds.
 */

const dir = mkdtempSync(join(tmpdir(), 'agentforge-drift-route-'));
process.env['SDD_DB_PATH'] = join(dir, 'drift.db');

const { getDb, closeDb } = await import('@agentforge/db');
const { recordDriftCheck } = await import('@agentforge/orchestrator');
const helpers = await import('../../../packages/orchestrator/test/helpers.ts');
const route = await import('@/app/api/specs/[id]/drift/route');
const { ThreadHeader, driftTitle } = await import('@/components/workspace/thread-header');
const { req, anonReq } = await (await import('./session')).createTestSession(helpers.HUMAN.id);

afterAll(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

const get = (id: string, anon = false) =>
  route.GET((anon ? anonReq : req)(`/api/specs/${id}/drift`), { params: Promise.resolve({ id }) });

describe('GET /api/specs/:id/drift', () => {
  it('refuses a signed-out caller and an unknown spec', async () => {
    const spec = helpers.makeSpec(getDb());
    expect((await get(spec.id, true)).status).toBe(401);
    expect((await get('spec_doesnotexist1')).status).toBe(404);
  });

  it('reports null before any check, then the latest verdict', async () => {
    const spec = helpers.makeSpec(getDb());
    expect(await (await get(spec.id)).json()).toEqual({ drift: null });
    recordDriftCheck(
      getDb(),
      {
        spec_id: spec.id,
        spec_title: spec.title,
        commit: 'b'.repeat(40),
        status: 'stale',
        tests_run: true,
        findings: [
          {
            kind: 'test-missing',
            file: 'test/a.test.ts',
            criterion_id: 'AC-001',
            detail: 'the test that proved AC-001 is gone',
          },
        ],
        checked: { tests: 1, citations: 0 },
      },
      'ci',
    );
    const body = (await (await get(spec.id)).json()) as { drift: { status: string } };
    expect(body.drift.status).toBe('stale');
  });
});

describe('the header chip', () => {
  const render = (drift: DriftBadge | null) =>
    renderToStaticMarkup(
      createElement(ThreadHeader, {
        title: 'GST export',
        status: 'DONE' as const,
        mode: 'brownfield' as const,
        costUsd: 0,
        calls: 0,
        unverifiedRate: null,
        specId: 'spec_x',
        gateTasks: 0,
        gateVerified: 0,
        gateOpen: false,
        drift,
      }),
    );

  it('shows nothing before a check, and the verdict with its reason after', () => {
    expect(render(null)).not.toContain('Still true');
    const stale = {
      status: 'stale' as const,
      commit_sha: 'c'.repeat(40),
      created_at: '2026-12-24T10:00:00.000Z',
      findings: [{ detail: 'the test that proved AC-001 is gone' }],
    };
    const html = render(stale);
    expect(html).toContain('chip--fail');
    expect(html).toContain('Stale');
    expect(driftTitle(stale)).toBe(
      'Drift watch at cccccccccccc, 2026-12-24: the test that proved AC-001 is gone',
    );
    expect(render({ ...stale, status: 'fresh', findings: [] })).toContain('Still true');
  });
});
