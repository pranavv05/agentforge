import { SPEC_STATES, type SpecMode, type SpecState } from '@agentforge/contract';
import { labelFor } from '@/components/workspace/status';

/**
 * The command palette's commands, as data.
 *
 * Pure so the list a reader sees can be tested without a browser: which commands exist for
 * which spec, which only appear once something is typed, and how a query narrows them.
 * The component in `command-palette.tsx` only renders this and moves a highlight over it.
 */

/** The views a spec can open in its right-hand pane, in the order the palette lists them. */
export const SPEC_VIEWS = [
  'requirements',
  'design',
  'tasks',
  'context',
  'gate',
  'audit',
  'trace',
] as const;

export type SpecView = (typeof SPEC_VIEWS)[number];

export const VIEW_LABEL: Readonly<Record<SpecView, string>> = {
  requirements: 'Requirements',
  design: 'Design',
  tasks: 'Tasks',
  context: 'Context and grounding',
  gate: 'Gate record',
  audit: 'Audit log',
  trace: 'Trace matrix',
};

/** Words a reader might type for a view that its label does not contain. */
const VIEW_KEYWORDS: Readonly<Record<SpecView, string>> = {
  requirements: 'requirements.md ears criteria',
  design: 'design.md architecture',
  tasks: 'tasks.md plan',
  context: 'context.md scan evidence claims verifier',
  gate: 'tests verified checks runs claude code mcp hand-off',
  audit: 'history timeline transitions approvals log',
  trace: 'compliance traceability rules coverage gst tds',
};

export interface PaletteSpec {
  readonly id: string;
  readonly title: string;
  readonly status: SpecState;
  readonly mode: SpecMode;
}

export type PaletteAction =
  { readonly type: 'navigate'; readonly href: string } | { readonly type: 'theme' };

export interface PaletteCommand {
  /** Unique and safe as a DOM id fragment. */
  readonly id: string;
  readonly group: string;
  readonly label: string;
  /** A second, quieter line: the spec a document belongs to, or a state. */
  readonly hint: string | null;
  readonly keywords: string;
  readonly action: PaletteAction;
  /** Listed only once something is typed, so the empty palette stays short. */
  readonly searchOnly: boolean;
}

function at(state: SpecState): number {
  return SPEC_STATES.indexOf(state);
}

/**
 * The views that have something behind them at a spec's state.
 *
 * The audit log and the trace exist from the first moment; a document exists from the
 * state its gate is reached in. A failed spec offers only the two that always exist,
 * because which documents it got to before failing is not knowable from its state alone,
 * and a command that opens an empty pane is a broken promise.
 */
export function viewsFor(status: SpecState, mode: SpecMode): readonly SpecView[] {
  if (status === 'FAILED') return ['audit', 'trace'];
  const reached = (state: SpecState): boolean => at(status) >= at(state);
  return SPEC_VIEWS.filter((view) => {
    switch (view) {
      case 'context':
        return mode === 'brownfield' && reached('CONTEXT_READY');
      case 'requirements':
        return reached('REQ_AWAITING_APPROVAL');
      case 'design':
        return reached('DESIGN_AWAITING_APPROVAL');
      case 'tasks':
      case 'gate':
        return reached('TASKS_GENERATED');
      case 'audit':
      case 'trace':
        return true;
    }
  });
}

/** Every command for a set of specs, with the open one's views listed first. */
export function buildCommands(
  specs: readonly PaletteSpec[],
  currentId: string | null,
): readonly PaletteCommand[] {
  const current = specs.find((spec) => spec.id === currentId) ?? null;
  const commands: PaletteCommand[] = [
    {
      id: 'go-overview',
      group: 'Go to',
      label: 'Overview',
      hint: 'What code decided, across every spec',
      keywords: 'home dashboard numbers',
      action: { type: 'navigate', href: '/workspace' },
      searchOnly: false,
    },
    {
      id: 'go-new',
      group: 'Go to',
      label: 'New spec',
      hint: 'Describe a feature',
      keywords: 'create start feature request',
      action: { type: 'navigate', href: '/workspace/new' },
      searchOnly: false,
    },
  ];

  const viewCommand = (spec: PaletteSpec, view: SpecView, group: string): PaletteCommand => ({
    id: `view-${spec.id}-${view}`,
    group,
    label: VIEW_LABEL[view],
    hint: group === 'This spec' ? null : spec.title,
    keywords: `${VIEW_KEYWORDS[view]} ${spec.title}`,
    action: { type: 'navigate', href: `/workspace/${spec.id}?doc=${view}` },
    searchOnly: group !== 'This spec',
  });

  if (current !== null) {
    for (const view of viewsFor(current.status, current.mode)) {
      commands.push(viewCommand(current, view, 'This spec'));
    }
  }

  for (const spec of specs) {
    commands.push({
      id: `spec-${spec.id}`,
      group: 'Specs',
      label: spec.title,
      hint: labelFor(spec.status),
      keywords: `${spec.mode === 'brownfield' ? 'existing repo' : 'new code'} ${spec.status}`,
      action: { type: 'navigate', href: `/workspace/${spec.id}` },
      searchOnly: false,
    });
  }

  for (const spec of specs) {
    if (spec.id === currentId) continue;
    for (const view of viewsFor(spec.status, spec.mode)) {
      commands.push(viewCommand(spec, view, 'Documents'));
    }
  }

  commands.push({
    id: 'theme',
    group: 'Preferences',
    label: 'Toggle theme',
    hint: 'Switch between light and dark',
    keywords: 'dark light mode appearance colour color',
    action: { type: 'theme' },
    searchOnly: false,
  });

  return commands;
}

/** The most the palette lists at once; typing narrows it further. */
export const MAX_RESULTS = 40;

/**
 * The commands a query leaves, best first within each group.
 *
 * Every word typed has to appear somewhere in the label, the hint or the keywords, so
 * "gate login" finds the login spec's gate record. A label that starts with the query
 * ranks above one that merely contains it. Groups keep their order, so the list does not
 * reshuffle under the reader's eyes as they type.
 */
export function filterCommands(
  commands: readonly PaletteCommand[],
  query: string,
): readonly PaletteCommand[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return commands.filter((c) => !c.searchOnly).slice(0, MAX_RESULTS);

  const phrase = words.join(' ');
  const groups: string[] = [];
  const byGroup = new Map<string, { command: PaletteCommand; score: number }[]>();

  for (const command of commands) {
    const haystack = `${command.label} ${command.hint ?? ''} ${command.keywords}`.toLowerCase();
    if (!words.every((word) => haystack.includes(word))) continue;

    const label = command.label.toLowerCase();
    const score = label.startsWith(phrase) ? 0 : label.includes(phrase) ? 1 : 2;
    if (!byGroup.has(command.group)) {
      groups.push(command.group);
      byGroup.set(command.group, []);
    }
    byGroup.get(command.group)?.push({ command, score });
  }

  return groups
    .flatMap((group) =>
      [...(byGroup.get(group) ?? [])].sort((a, b) => a.score - b.score).map((r) => r.command),
    )
    .slice(0, MAX_RESULTS);
}

/** The highlighted index after a key press, wrapping at both ends. */
export function moveIndex(index: number, length: number, key: string): number {
  if (length === 0) return 0;
  switch (key) {
    case 'ArrowDown':
      return (index + 1) % length;
    case 'ArrowUp':
      return (index - 1 + length) % length;
    case 'Home':
      return 0;
    case 'End':
      return length - 1;
    default:
      return index;
  }
}

export interface PaletteGroup {
  readonly group: string;
  readonly items: { readonly command: PaletteCommand; readonly index: number }[];
}

/** Results in their groups, each keeping its index in the flat list the arrows move over. */
export function groupResults(results: readonly PaletteCommand[]): PaletteGroup[] {
  const out: PaletteGroup[] = [];
  results.forEach((command, index) => {
    const last = out[out.length - 1];
    if (last?.group === command.group) last.items.push({ command, index });
    else out.push({ group: command.group, items: [{ command, index }] });
  });
  return out;
}
