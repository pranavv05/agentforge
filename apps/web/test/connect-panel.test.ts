import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ConnectPanel, connectCommands } from '@/components/workspace/connect-panel';

/** The hand-off shown in the gate record while a spec is released for implementation. */
describe('ConnectPanel', () => {
  const spec = 'spec_abcdefgh12';

  it('puts this spec into the one-time setup command', () => {
    const c = connectCommands(spec, { enabled: false, origin: 'http://localhost:3000' });
    expect(c.local).toBe(`npm run connect -- /absolute/path/to/your/repo --spec ${spec}`);
    expect(c.start).toBe('claude');
    expect(c.remote).toBeNull();
  });

  it('offers the URL form only when remote MCP is on, and never prints a token', () => {
    const c = connectCommands(spec, { enabled: true, origin: 'https://forge.example' });
    expect(c.remote).toContain('https://forge.example/api/mcp');
    expect(c.remote).toContain('$SDD_MCP_TOKEN');
    expect(c.remote).toContain(`X-SDD-Spec: ${spec}`);

    const html = renderToStaticMarkup(
      createElement(ConnectPanel, {
        specId: spec,
        remoteEnabled: true,
        origin: 'https://forge.example',
      }),
    );
    expect(html).toContain('Hand it to Claude Code');
    expect(html).toContain('Or connect by URL');
    expect(html).not.toMatch(/Bearer [A-Za-z0-9]{20,}/);
  });

  it('gives every command a labelled copy button', () => {
    const html = renderToStaticMarkup(
      createElement(ConnectPanel, {
        specId: spec,
        remoteEnabled: false,
        origin: 'http://localhost:3000',
      }),
    );
    expect(html.match(/<button[^>]*type="button"[^>]*>Copy<\/button>/g)).toHaveLength(2);
    expect(html).not.toContain('Or connect by URL');
  });
});
