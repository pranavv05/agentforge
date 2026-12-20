import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ScopeReport, TestProof } from '@agentforge/contract';
import { proofCheck, scopeCheck } from '@/components/workspace/gate-model';

/**
 * The landing page's picture of the gate, held to what the workspace actually says.
 *
 * The hero shows one run of the test gate refusing a completion. Its value is that it is
 * the product rather than an illustration of an idea, and that holds only while its
 * sentences are the ones the workspace's gate record renders for the same verdicts. They
 * are written out in the hero (it is static markup) and computed in `gate-model.ts`, so
 * this test is what stops the two drifting apart when either is reworded.
 */

const hero = readFileSync(join(import.meta.dirname, '..', 'components', 'site', 'Hero.tsx'), 'utf8')
  // JSX text wraps across lines; compare as a reader would see it.
  .replace(/\s+/g, ' ')
  .replace(/’/g, "'");

const start = '9b20e4d1c6a8'.padEnd(40, '0');

describe('the hero gate record', () => {
  it('says what the workspace says when the named tests did not fail first', () => {
    const proof: TestProof = {
      start_commit: start,
      command: 'npx vitest run',
      exit_code: 0,
      after_exit_code: 0,
      failed_before: false,
      reason: null,
      output_tail: '',
    };
    const check = proofCheck(proof);

    expect(check.verdict).toBe('fail');
    expect(hero).toContain(check.headline);
    expect(hero).toContain(check.label);
  });

  it('says what the workspace says when every changed file is in scope', () => {
    const scope: ScopeReport = {
      start_commit: start,
      blocked: false,
      mode: 'warn',
      files: ['a.ts', 'b.ts', 'a.test.ts'].map((path) => ({
        path,
        change: 'modified' as const,
        in_scope: true,
        reason: 'cited by the task',
      })),
    };
    const check = scopeCheck(scope);

    expect(check.verdict).toBe('pass');
    expect(hero).toContain(check.headline);
  });

  it('uses the workspace label for the tests row', () => {
    expect(hero).toContain('Tests at the commit');
    expect(hero).toContain('Tests passed at');
  });

  it('is real text in a figure, not an image or a set of links', () => {
    const figure = hero.slice(
      hero.indexOf('function GateRecord'),
      hero.indexOf('export function Hero'),
    );

    expect(figure).toContain('<figure');
    expect(figure).toContain('<figcaption');
    expect(figure).not.toContain('<a ');
    expect(figure).not.toContain('<img');
  });
});
