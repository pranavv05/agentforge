'use client';

import { useEffect, useState } from 'react';

/**
 * How to point Claude Code at this spec, shown where the work is handed over.
 *
 * The hand-off used to live only in the README, as three steps and two exports. Now the
 * gate record shows the one command that sets a repository up, with this spec's id
 * already in it, and, when the server has remote MCP switched on, the URL form too. The
 * token itself is never rendered: the command refers to it by its variable name, so the
 * page can be screenshotted or shared without leaking it.
 */

function CopyLine({ label, command }: { label: string; command: string }) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => {
      setCopied(false);
    }, 1600);
    return () => {
      clearTimeout(timer);
    };
  }, [copied]);

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
    } catch {
      // Denied permission or an insecure origin: the command is still on screen to select.
      setCopied(false);
    }
  }

  return (
    <div className="connect__line">
      <span className="connect__label">{label}</span>
      <pre className="connect__cmd">
        <code>{command}</code>
      </pre>
      <button className="connect__copy" type="button" onClick={() => void copy()}>
        {copied ? 'Copied' : 'Copy'}
      </button>
      <span className="visually-hidden" role="status">
        {copied ? `${label} copied` : ''}
      </span>
    </div>
  );
}

export function connectCommands(
  specId: string,
  remote: { enabled: boolean; origin: string },
): { local: string; start: string; remote: string | null } {
  return {
    local: `npm run connect -- /absolute/path/to/your/repo --spec ${specId}`,
    start: 'claude',
    remote: remote.enabled
      ? `claude mcp add --transport http agentforge ${remote.origin}/api/mcp ` +
        `--header "Authorization: Bearer $SDD_MCP_TOKEN" --header "X-SDD-Spec: ${specId}"`
      : null,
  };
}

export function ConnectPanel({
  specId,
  remoteEnabled,
  origin,
}: {
  specId: string;
  remoteEnabled: boolean;
  origin: string;
}) {
  const commands = connectCommands(specId, { enabled: remoteEnabled, origin });

  return (
    <section className="connect" aria-labelledby="connect-title">
      <h3 className="connect__title" id="connect-title">
        Hand it to Claude Code
      </h3>
      <p className="connect__lede">
        Once per repository, from the AgentForge checkout. Afterwards plain <code>claude</code> in
        that repository starts the AgentForge server and the edit hook by itself.
      </p>
      <CopyLine label="Set the repository up" command={commands.local} />
      <CopyLine label="Then start Claude Code there" command={commands.start} />
      {commands.remote !== null && <CopyLine label="Or connect by URL" command={commands.remote} />}
    </section>
  );
}
