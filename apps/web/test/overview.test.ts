import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { OverviewResponseSchema, SPEC_STATES, type OverviewResponse } from '@agentforge/contract';
import { Overview, type OverviewSpec } from '@/components/workspace/overview';
import {
  REFUSAL_ROWS,
  barWidth,
  overviewHeadline,
  percent,
  refusals,
  stageIndex,
  usd,
} from '@/components/workspace/overview-model';

/**
 * The workspace home. Every sentence and number on it is computed from an answer of
 * `GET /api/overview`, parsed here with the contract's own schema so a fixture that the
 * route could never send is refused before it is rendered.
 */

const answer = (patch: Partial<OverviewResponse> = {}): OverviewResponse =>
  OverviewResponseSchema.parse({
    specs: { total: 3, awaiting_you: 1, implementing: 1, done: 0, failed: 0 },
    approvals: { human: 4, non_human: 0 },
    tasks: { total: 5, verified: 2 },
    gate: { runs: 7, refused: { tests: 2, proof: 1, scope: 0, secrets: 1 } },
    grounding: { claims: 9, unverified: 1, unverified_rate: 1 / 9 },
    spend_usd: 0.3412,
    audit_entries: 31,
    ...patch,
  });

const SPECS: readonly OverviewSpec[] = [
  {
    id: 'spec_a',
    title: 'Invoice numbering',
    status: 'IMPLEMENTING',
    mode: 'greenfield',
    awaiting: false,
  },
  {
    id: 'spec_b',
    title: 'GST export',
    status: 'REQ_AWAITING_APPROVAL',
    mode: 'greenfield',
    awaiting: true,
  },
  { id: 'spec_c', title: 'TDS payouts', status: 'DONE', mode: 'brownfield', awaiting: false },
];

describe('the overview model', () => {
  it('leads with what is waiting on the reader', () => {
    expect(overviewHeadline(answer())).toBe('1 spec is waiting on you');
    expect(
      overviewHeadline(
        answer({ specs: { total: 3, awaiting_you: 2, implementing: 0, done: 0, failed: 0 } }),
      ),
    ).toBe('2 specs are waiting on you');
    expect(
      overviewHeadline(
        answer({ specs: { total: 3, awaiting_you: 0, implementing: 0, done: 3, failed: 0 } }),
      ),
    ).toBe('Nothing is waiting on you');
    expect(
      overviewHeadline(
        answer({ specs: { total: 0, awaiting_you: 0, implementing: 0, done: 0, failed: 0 } }),
      ),
    ).toBe('Nothing here yet');
  });

  it('adds the refusals across every check', () => {
    expect(refusals(answer())).toBe(4);
    expect(REFUSAL_ROWS.map((row) => row.key)).toEqual(['tests', 'proof', 'scope', 'secrets']);
  });

  it('scales bars to the largest, keeps a zero at zero, and keeps a small count visible', () => {
    expect(barWidth(0, 5)).toBe(0);
    expect(barWidth(5, 5)).toBe(100);
    expect(barWidth(1, 100)).toBe(4);
    expect(barWidth(3, 0)).toBe(0);
  });

  it('formats rates and money', () => {
    expect(percent(1 / 9)).toBe('11.1%');
    expect(usd(0.3412)).toBe('$0.3412');
    expect(usd(12.5)).toBe('$12.50');
  });

  it('places every state in one of the six stages, and failed in none', () => {
    for (const state of SPEC_STATES) {
      const at = stageIndex(state);
      if (state === 'FAILED') expect(at).toBe(0);
      else expect(at).toBeGreaterThanOrEqual(1);
      expect(at).toBeLessThanOrEqual(6);
    }
    expect(stageIndex('DONE')).toBe(6);
  });
});

describe('the overview page', () => {
  const html = renderToStaticMarkup(createElement(Overview, { overview: answer(), specs: SPECS }));

  it('has one h1, and it is the computed headline', () => {
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).toContain('1 spec is waiting on you.');
  });

  it('shows the tiles from the answer', () => {
    expect(html).toContain('Waiting on you');
    expect(html).toMatch(
      /Tasks verified by the gate<\/dt><dd class="tabular">2<span class="tile__of">\/5/,
    );
    expect(html).toContain('31 audit entries');
  });

  it('colours only what is a verdict: amber for waiting, green for verified, red for refusals above zero', () => {
    expect(html).toContain('tile tile--wait');
    expect(html).toContain('tile tile--pass');
    // Scope refused nothing, so its row is not marked; the other three are.
    expect(html.match(/refusal refusal--hit/g)).toHaveLength(3);
  });

  it('says why approvals by anything but a person are zero', () => {
    expect(html).toContain('the approval schema admits only a human actor');
  });

  it('lists the spec waiting on you first, each linking to its thread', () => {
    expect(html.indexOf('GST export')).toBeLessThan(html.indexOf('Invoice numbering'));
    for (const spec of SPECS) expect(html).toContain(`href="/workspace/${spec.id}"`);
  });

  it('draws a finished spec’s stage bar green and nothing else green in the bars', () => {
    expect(html.match(/sbar__seg--done/g)).toHaveLength(6);
  });

  it('marks the stage that waits on the reader amber, and a running one with the accent', () => {
    expect(html.match(/sbar__seg--wait/g)).toHaveLength(1);
    expect(html.match(/sbar__seg--here/g)).toHaveLength(1);
  });

  it('greys a zero rather than colouring it', () => {
    const calm = renderToStaticMarkup(
      createElement(Overview, {
        overview: answer({
          specs: { total: 1, awaiting_you: 0, implementing: 0, done: 0, failed: 0 },
          tasks: { total: 0, verified: 0 },
          gate: { runs: 0, refused: { tests: 0, proof: 0, scope: 0, secrets: 0 } },
        }),
        specs: [],
      }),
    );
    expect(calm).not.toContain('tile--wait');
    expect(calm).not.toContain('tile--pass');
    expect(calm).not.toContain('refusal--hit');
    expect(calm).toContain('No specs yet.');
  });
});
