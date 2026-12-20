/**
 * MCP server entry point.
 *
 * Run over stdio by Claude Code, which is why nothing here may write to stdout: the
 * transport owns it. Diagnostics go to stderr.
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createSddServer } from '@agentforge/mcp-server';
import { applySessionConfig } from './session-config.ts';

async function main(): Promise<void> {
  // A repository set up with `npm run connect` carries its database path and test command
  // in .sdd/config.json, so a session needs no exports. The environment still wins.
  const applied = applySessionConfig(process.cwd());
  if (applied.length > 0) {
    process.stderr.write(`agentforge-sdd: settings from .sdd/config.json: ${applied.join(', ')}\n`);
  }
  const server = createSddServer();
  await server.connect(new StdioServerTransport());
  process.stderr.write('agentforge-sdd MCP server connected over stdio\n');
}

main().catch((error: unknown) => {
  process.stderr.write(
    `agentforge-sdd MCP server failed to start: ${
      error instanceof Error ? error.message : String(error)
    }\n`,
  );
  process.exit(1);
});
