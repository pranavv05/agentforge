/**
 * The web app end to end, as a signed-in user would use it, against a running server.
 *
 *   npm run e2e:web -- [http://localhost:3000]
 *
 * Needs a seeded database (`npm run db:reset && npm run db:seed`) and a running server
 * (`npm run build && npm run start --workspace @agentforge/web`). Spends nothing: it calls
 * no route that runs a model, and checks that those routes fail clearly without a key.
 *
 * What it does, in the order a person would: opens the public pages; signs up; opens the
 * workspace; creates a spec; opens each seeded spec and each of its documents; approves the
 * seeded requirements with the hash it was shown, then tries the same approval again with a
 * stale hash and expects a refusal; reads the audit trail, cost, trace and gate record; and,
 * when SDD_MCP_TOKEN is set, claims a task over the remote MCP endpoint.
 *
 * Every page is checked for a 200 and for the absence of Next.js's error markers, so a
 * page that renders an error boundary counts as a failure even though it answered.
 */
import { canonicalize, sha256Hex } from '@agentforge/db';

const base = (process.argv[2] ?? 'http://localhost:3000').replace(/\/$/, '');
let step = 0;
let failures = 0;
let cookie = '';

function ok(condition: boolean, what: string, detail?: unknown): void {
  step += 1;
  if (condition) {
    console.log(`✓ ${String(step)}. ${what}`);
    return;
  }
  failures += 1;
  console.error(`✗ ${String(step)}. ${what}`);
  if (detail !== undefined) {
    console.error(typeof detail === 'string' ? detail.slice(0, 800) : detail);
  }
}

async function http(
  path: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<{ status: number; text: string; json: unknown; headers: Headers }> {
  const response = await fetch(`${base}${path}`, {
    method: init.method ?? 'GET',
    headers: {
      origin: base,
      ...(cookie.length > 0 ? { cookie } : {}),
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...init.headers,
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    redirect: 'manual',
  });
  const text = await response.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  return { status: response.status, text, json, headers: response.headers };
}

/**
 * A page answered and did not render Next's error UI. The not-found template is inlined in
 * every page's flight data, so the check reads the document title and Next's error root,
 * not the raw text.
 */
function rendered(page: { status: number; text: string }): boolean {
  const title = /<title>([^<]*)<\/title>/.exec(page.text)?.[1] ?? '';
  return (
    page.status === 200 &&
    !/^(404|500)\b/.test(title) &&
    !page.text.includes('id="__next_error__"') &&
    !page.text.includes('Application error: a ')
  );
}

interface Spec {
  id: string;
  status: string;
  mode: string;
  version: number;
  title: string;
}

async function main(): Promise<void> {
  // ---- public pages, signed out
  for (const path of ['/', '/docs', '/compare', '/sign-in', '/sign-up']) {
    ok(rendered(await http(path)), `public page ${path} renders`);
  }
  const guarded = await http('/api/specs');
  ok(guarded.status === 401, 'the API refuses a signed-out request', guarded.status);

  // ---- sign up
  const email = `e2e-${String(Date.now())}@example.com`;
  const signUp = await http('/api/auth/sign-up/email', {
    method: 'POST',
    body: { name: 'E2E Reviewer', email, password: 'correct-horse-battery-staple-42' },
  });
  const setCookie = signUp.headers.getSetCookie();
  cookie = setCookie.map((c) => c.split(';')[0]).join('; ');
  ok(
    signUp.status === 200 && cookie.length > 0,
    'a new user can sign up and gets a session',
    signUp.text,
  );

  // ---- workspace
  const home = await http('/workspace');
  ok(rendered(home), 'the workspace opens for the signed-in user');
  ok(
    /waiting on you/i.test(home.text) && home.text.includes('What the gate refused'),
    'the home is the overview once specs exist',
  );
  const overview = (await http('/api/overview')).json as {
    specs: { total: number; awaiting_you: number };
    approvals: { non_human: number };
  } | null;

  const list = (await http('/api/specs?limit=50')).json as { specs: Spec[] } | null;
  ok(list !== null && list.specs.length >= 3, 'the seeded specs are listed', list);
  const specs = list?.specs ?? [];
  ok(
    overview !== null &&
      overview.specs.total === specs.length &&
      overview.approvals.non_human === 0,
    'the overview counts every spec, and no approval came from a non-human',
    overview,
  );

  // ---- create a spec
  const created = await http('/api/specs', {
    method: 'POST',
    body: {
      title: 'E2E: export invoices to CSV',
      description: 'Let finance export a month of invoices as CSV.',
      mode: 'greenfield',
      repo_path: null,
    },
  });
  const newSpec = (created.json as { spec?: Spec } | null)?.spec;
  ok(
    created.status === 201 && newSpec?.status === 'CREATED',
    'a spec can be created',
    created.text,
  );
  if (newSpec !== undefined) {
    ok(rendered(await http(`/workspace/${newSpec.id}`)), 'the new spec opens');
    const bad = await http('/api/specs', {
      method: 'POST',
      body: { title: '', description: 'x', mode: 'greenfield', repo_path: null },
    });
    ok(
      bad.status === 400 && bad.text.includes('VALIDATION'),
      'an invalid spec is refused with a validation error',
      bad.text,
    );
  }

  // ---- every seeded spec and every document view
  for (const spec of specs) {
    for (const doc of [
      '',
      '?doc=requirements',
      '?doc=design',
      '?doc=tasks',
      '?doc=context',
      '?doc=gate',
      '?doc=audit',
      '?doc=trace',
    ]) {
      const page = await http(`/workspace/${spec.id}${doc}`);
      ok(rendered(page), `${spec.title} ${doc || '(thread)'} renders`, page.status);
    }
    for (const api of [
      '',
      '/audit',
      '/cost',
      '/tasks',
      '/gate',
      '/compliance/trace',
      '/clarifications',
      '/evidence',
    ]) {
      const r = await http(`/api/specs/${spec.id}${api}`);
      ok(r.status === 200, `GET /api/specs/:id${api} answers for ${spec.status}`, r.text);
    }
  }
  // ---- the evidence bundle: a download whose hash anyone can recompute
  const evidenceSpec = specs.find((s) => s.status === 'READY_FOR_IMPLEMENTATION') ?? specs[0];
  if (evidenceSpec !== undefined) {
    const bundle = await http(`/api/specs/${evidenceSpec.id}/evidence`);
    const body = bundle.json as (Record<string, unknown> & { sha256?: string }) | null;
    ok(
      (bundle.headers.get('content-disposition') ?? '').startsWith('attachment;'),
      'the evidence bundle downloads as a file',
      bundle.headers.get('content-disposition'),
    );
    const rest: Record<string, unknown> = { ...body };
    Reflect.deleteProperty(rest, 'sha256');
    ok(
      body !== null && sha256Hex(canonicalize(rest)) === body.sha256,
      'and its SHA-256 matches the canonical JSON of everything else in it',
    );
    const saved = cookie;
    cookie = '';
    const anon = await http(`/api/specs/${evidenceSpec.id}/evidence`);
    cookie = saved;
    ok(anon.status === 401, 'the evidence bundle is refused without a session', anon.status);
  }

  ok(
    (await http('/workspace/spec_doesnotexist1')).text.length > 0,
    'an unknown spec shows a page, not a crash',
  );

  // ---- approve the seeded requirements with the hash shown, then replay a stale hash
  const awaiting = specs.find((s) => s.status === 'REQ_AWAITING_APPROVAL');
  if (awaiting !== undefined) {
    const artifact = (await http(`/api/specs/${awaiting.id}/artifacts/requirements`)).json as {
      artifact: { content_hash: string };
      spec?: Spec;
    } | null;
    const hash = artifact?.artifact.content_hash ?? '';
    const current = ((await http(`/api/specs/${awaiting.id}`)).json as { spec: Spec }).spec;
    const approve = await http(`/api/specs/${awaiting.id}/artifacts/requirements/decide`, {
      method: 'POST',
      body: {
        expected_version: current.version,
        content_hash: hash,
        decision: 'approve',
        comment: null,
      },
    });
    ok(
      approve.status === 200 && approve.text.includes('REQ_APPROVED'),
      'requirements approve with the hash that was shown',
      approve.text,
    );

    const stale = await http(`/api/specs/${awaiting.id}/artifacts/requirements/decide`, {
      method: 'POST',
      body: {
        expected_version: current.version,
        content_hash: hash,
        decision: 'approve',
        comment: null,
      },
    });
    ok(stale.status === 409, 'the same approval sent again is refused as stale', stale.text);

    const gate = (await http(`/api/specs/${awaiting.id}/gate`)).json as {
      stages: {
        key: string;
        state: string;
        approved_by: string | null;
        content_hash: string | null;
      }[];
    } | null;
    const req = gate?.stages.find((s) => s.key === 'requirements');
    ok(
      req?.state === 'done' && req.content_hash === hash && req.approved_by === email,
      'the stage strip shows who approved, bound to that hash',
      req,
    );

    // Drafting the design runs a model. Without a key it must say so, not crash.
    const draft = await http(`/api/specs/${awaiting.id}/design/draft`, {
      method: 'POST',
      body: { expected_version: current.version + 1, idempotency_key: `e2e-${String(Date.now())}` },
    });
    ok(
      draft.status >= 400 && draft.status < 600 && draft.status !== 500,
      'a model route without a key fails with a clear error, not a 500',
      `${String(draft.status)} ${draft.text}`,
    );
    const after = ((await http(`/api/specs/${awaiting.id}`)).json as { spec: Spec }).spec;
    ok(
      after.status === 'REQ_APPROVED',
      'and the spec stays where it was, not parked in DESIGN_DRAFTING',
      after.status,
    );
  }

  // ---- the hand-off, on screen, for the released spec
  const released = specs.find((s) => s.status === 'READY_FOR_IMPLEMENTATION');
  if (released !== undefined) {
    const page = await http(`/workspace/${released.id}?doc=gate`);
    ok(
      page.text.includes('Hand it to Claude Code') && page.text.includes(`--spec ${released.id}`),
      'the gate record shows the setup command with this spec in it',
    );
    ok(!/Bearer [A-Za-z0-9-]{20,}/.test(page.text), 'and never prints the remote MCP token');
  }

  // ---- remote MCP, when switched on
  const token = process.env['SDD_MCP_TOKEN'];
  const ready = specs.find((s) => s.status === 'READY_FOR_IMPLEMENTATION');
  if (token !== undefined && ready !== undefined) {
    const headers = {
      authorization: `Bearer ${token}`,
      'x-sdd-spec': ready.id,
      accept: 'application/json, text/event-stream',
    };
    const rpc = (id: number, method: string, params: unknown) =>
      http('/api/mcp', { method: 'POST', headers, body: { jsonrpc: '2.0', id, method, params } });
    const init = await rpc(1, 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'e2e', version: '1' },
    });
    ok(
      init.status === 200 && init.text.includes('agentforge-sdd'),
      'remote MCP initialises with the token',
      init.text,
    );
    const next = await rpc(2, 'tools/call', { name: 'next_task', arguments: {} });
    ok(next.text.includes('TASK-001'), 'remote MCP hands out the next task', next.text);
  }

  console.log(
    failures === 0
      ? `\nAll ${String(step)} checks passed.`
      : `\n${String(failures)} of ${String(step)} checks failed.`,
  );
  if (failures > 0) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
