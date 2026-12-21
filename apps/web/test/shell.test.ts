import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The dock and the rail read the route; on the server render there is no router.
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/workspace',
  useParams: () => ({ id: 'spec_a' }),
}));

const { Dock } = await import('@/components/workspace/dock');
const { Rail, initials } = await import('@/components/workspace/rail');
const { ThreadHeader, evidenceFile, evidenceHref } =
  await import('@/components/workspace/thread-header');

/**
 * The third pass's frame: the dock, the spec rail, and the record links in the spec
 * header. What is pinned here is what a keyboard or screen-reader user depends on, and
 * the address of the evidence download, which another branch serves.
 */

describe('the dock', () => {
  const html = renderToStaticMarkup(createElement(Dock, { onSearch: () => undefined }));

  it('names every icon in real text, not only in a tooltip attribute', () => {
    for (const name of ['Overview', 'New spec', 'Search', 'AgentForge home']) {
      expect(html).toContain(name);
    }
  });

  it('marks the overview as the current page at /workspace', () => {
    expect(html).toMatch(
      /aria-current="page"[^>]*href="\/workspace"|href="\/workspace"[^>]*aria-current="page"/,
    );
  });

  it('advertises the palette shortcut to assistive technology', () => {
    expect(html).toContain('aria-keyshortcuts="Control+K Meta+K"');
  });

  it('is a labelled navigation landmark', () => {
    expect(html).toContain('<nav class="dock" aria-label="Workspace">');
  });
});

describe('the spec rail', () => {
  const html = renderToStaticMarkup(
    createElement(Rail, {
      threads: [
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
      ],
      user: { name: 'Pranav Vatsa', role: 'reviewer' },
    }),
  );

  it('lists what waits on you first, and marks the open spec', () => {
    expect(html.indexOf('GST export')).toBeLessThan(html.indexOf('Invoice numbering'));
    expect(html).toMatch(/aria-current="page"[^>]*>.*Invoice numbering/);
  });

  it('starts a new spec at /workspace/new, since /workspace is the overview', () => {
    expect(html).toContain('href="/workspace/new"');
  });

  it('draws initials from the account name', () => {
    expect(initials('Pranav Vatsa')).toBe('PV');
    expect(initials('  reviewer ')).toBe('R');
    expect(initials('')).toBe('');
  });
});

describe('the spec header’s record links', () => {
  const render = (view: string | null) =>
    renderToStaticMarkup(
      createElement(ThreadHeader, {
        title: 'Invoice numbering',
        status: 'IMPLEMENTING',
        mode: 'greenfield',
        costUsd: 0.29,
        calls: 3,
        unverifiedRate: null,
        specId: 'spec_a',
        gateTasks: 2,
        gateVerified: 1,
        gateOpen: false,
        view,
      }),
    );

  it('links the audit log and the trace into the pane', () => {
    const html = render(null);
    expect(html).toContain('href="/workspace/spec_a?doc=audit"');
    expect(html).toContain('href="/workspace/spec_a?doc=trace"');
  });

  it('marks the open record as current, and its link closes it', () => {
    const html = render('audit');
    expect(html).toContain('<a class="tool" aria-current="page" href="/workspace/spec_a">');
  });

  it('downloads the evidence bundle from its route, as a file the browser saves', () => {
    const html = render(null);
    expect(evidenceHref('spec_a')).toBe('/api/specs/spec_a/evidence');
    expect(html).toContain(
      `href="/api/specs/spec_a/evidence" download="${evidenceFile('spec_a')}"`,
    );
  });

  it('names a route the contract declares, so the link cannot point at nothing', async () => {
    const { ROUTES } = await import('@agentforge/contract');
    expect(ROUTES.getEvidence.path).toBe('/api/specs/:id/evidence');
  });
});

describe('the shell stylesheet', () => {
  const css = readFileSync(
    join(import.meta.dirname, '..', 'app', '(workspace)', 'workspace.css'),
    'utf8',
  );

  it('keeps link colour at one class of specificity, so a component’s own colour wins', () => {
    // `.ws a { color: inherit }` outranked every single-class rule, so the inverted New
    // spec button drew its label in the button's own colour.
    expect(css).not.toMatch(/^\.ws a \{/m);
    expect(css).toContain('.ws :where(a) {');
  });

  it('hides the dock on a phone, where the top bar carries search and new spec', () => {
    const phone = css.slice(css.indexOf('@media (max-width: 54rem)'));
    expect(phone).toMatch(/\.dock \{\s*display: none;/);
    expect(phone).toMatch(/\.mbar__search \{[^}]*inline-size: 44px;/);
  });

  it('stills the palette’s entrance under reduced motion', () => {
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\)[\s\S]*animation-duration: 0\.001ms/,
    );
  });
});
