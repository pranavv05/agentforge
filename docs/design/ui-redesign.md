# Workspace UI redesign — "Instrument"

**Status:** implemented on branch `ui-redesign`. **Not yet seen in a real browser** — the
build environment has no browser, so this was verified by building, by `curl` of the
server-rendered pages, and by tests (see [Verification](#verification)).

## The problem this design answers

A college panel called AgentForge "just prompting an AI". The product's actual claim is the
opposite: **the model proposes, code decides**. Approvals bind to content hashes, the audit
log is append-only, and a task is only marked done when the test gate passes at the exact
commit. The previous interface hid all of that one click deep. A reviewer saw documents and
activity lines — the parts a model produces — and nothing on screen showed what code had
refused.

So the redesign has one organising rule: **model output is quiet, deterministic verdicts are
loud.** Documents, activity and agent turns are set in neutral greys. Approvals, hashes, test
runs, fail-before proofs and scope checks are the only things that get colour, and colour
there always means a verdict.

## References

Looked at for patterns, not copied. No logo, name or distinctive artwork was taken from any
of them.

| Reference | What was taken from it |
| --- | --- |
| Linear, "How we redesigned the Linear UI" — <https://linear.app/now/how-we-redesigned-the-linear-ui> | Themes generated from a few inputs, not 98 hand-picked values; elevation expressed through surface steps; Inter for UI with a display cut only for headings. |
| Linear, "Behind the latest design refresh" — <https://linear.app/now/behind-the-latest-design-refresh> | Navigation a few notches dimmer than the work area; fewer, lower-contrast dividers ("structure should be felt, not seen"); warmer, less saturated greys rather than blue-tinted ones. |
| Vercel Geist design guidance — <https://vercel.com/design.md> and <https://vercel.com/design/color> | Monochrome by default, colour only for state and always paired with a non-colour cue; 6px controls / 8px surfaces; a 4px spacing scale where each step is ≥1.5× the last; Geist Mono for commands, paths and identifiers; "default to stillness" — animate only to explain a change. |
| Raycast design system write-up — <https://aiskill.market/blog/inside-raycasts-design-system> | Surfaces separated by contrast rather than borders; monospace as an accent for code-like values; uniform row heights for scanning; high-contrast keyboard selection. |
| GitHub Actions run view — <https://github.blog/news-insights/product-news/improving-navigation-for-github-actions/>, <https://blog.github.com/news-insights/product-news/a-better-logs-experience-with-github-actions/> | Checks as a list of rows with one status each; colour reserved for attention states; logs collapsed by default and opened on demand. |
| Warp blocks — <https://docs.warp.dev/features/blocks/block-basics> | Command, output and exit status kept together as one unit — the model for a gate run (command · exit code · duration, with the output tail attached). |
| Linear token reference — <https://www.shadcn.io/design/linear/raw> | Calibration for a dark surface ladder (near-black canvas, 4–5 surface steps 4–8 L apart) and a tight type scale. |
| Awwwards "Developer" inspiration — <https://www.awwwards.com/inspiration_search/developer/>, Dribbble searches for CI / agent dashboards | Mostly marketing and portfolio work; useful mainly as a warning. The award-level product UIs that hold up (Linear, Vercel, Raycast) are restrained; the dashboard shots that look exciting in a thumbnail (glows, gradients, 3D cards) would make a verification screen harder to trust. Nothing was taken from these. |

## Principles

1. **Colour is a verdict.** Four verdict hues — pass, fail, warn, none — and one accent for
   what can be pressed or is running. Everything else is grey. *Why:* if colour appears only
   where code decided something, a reader's eye goes straight to the checks, which is the
   argument the product needs to make.
2. **Every verdict has a shape and a word.** Tick, cross, exclamation, dashed circle; and a
   visually hidden "passed / failed / warning / not checked" next to each. *Why:* colour-blind
   readers, printouts and screen readers get the same information; WCAG 1.4.1.
3. **Unchecked is grey, never green by omission.** A run whose fail-before proof was not run
   says "Not checked", in grey. *Why:* the gate screen must not overstate the guarantee; a
   missing proof shown as a pass would be the product lying about itself.
4. **Monospace means machine identity.** Hashes, commits, commands, task keys, state names.
   *Why:* it marks the things that are bytes rather than prose, and lets twelve-character
   hashes line up.
5. **Model output is quiet.** Agent activity is small grey text on a timeline rule; documents
   are set for reading, not decorated. *Why:* the model's output is the part the panel was
   sceptical of; it should read as a proposal, not as the product's headline.
6. **Stillness.** Motion only explains a change of state: a pane settling in (280 ms), a
   disclosure chevron rotating, the one "still running" ring on a live run. All of it is
   off under `prefers-reduced-motion`. *Why:* a verification tool that animates for
   decoration undermines its own seriousness, and pulsing indicators are noise (Geist).

## Token system

All in `apps/web/app/(workspace)/workspace.css`, scoped to `.ws`. A theme is only a palette:
light and dark differ only in the colour block.

### Colour

| Token | Light | Dark | Role |
| --- | --- | --- | --- |
| `--bg` | `#fafaf9` | `#0d0d0f` | Canvas: thread, header, footer |
| `--bg-rail` | `#f3f3f1` | `#0a0a0c` | Thread rail — one step *below* the canvas so navigation recedes |
| `--bg-panel` | `#ffffff` | `#131316` | Cards, document pane, gate tasks |
| `--bg-sunken` | `#f4f4f2` | `#0f0f12` | Wells: code, hash row, card footers, output tails |
| `--bg-hover` / `--bg-active` | `#eeeeeb` / `#e7e7e3` | `#1c1c21` / `#232329` | Hover and the selected rail item |
| `--line` / `--line-2` | `#e5e5e1` / `#d4d4cf` | `#222227` / `#2e2e35` | Hairlines; stronger borders on controls |
| `--fg` … `--fg-4` | `#17171a` `#3d3d44` `#5c5c64` `#6b6b73` | `#ececef` `#babac2` `#92929b` `#85858e` | Text, four steps |
| `--accent` / `--accent-fg` / `--accent-wash` | `#5145d8` / `#4a3fcf` / `#efeefe` | `#8f88ff` / `#a7a1ff` / `#1c1a3a` | Pressable, selected, running |
| `--pass` / `-wash` / `-line` | `#137a3a` / `#eaf6ee` / `#bfe3cb` | `#4cc36f` / `#0e2416` / `#1d4a2b` | Verdict: passed, approved, verified |
| `--fail` / `-wash` / `-line` | `#c0271c` / `#fcefed` / `#f2c4be` | `#ff6e64` / `#2b1311` / `#5b2621` | Verdict: failed, refused, out of scope |
| `--warn` / `-wash` / `-line` | `#985000` / `#fdf3e1` / `#efd39f` | `#e5ad45` / `#2a1f0b` / `#4f3b15` | Waiting on a person; recorded-not-refused |
| `--none` | `#7a7a82` | `#6b6b74` | Not checked, not started |

*Why warm neutrals:* Linear's refresh moved away from blue-tinted greys because they read as
cold and dated; a warm grey keeps the indigo accent and the verdict hues as the only
saturated colours on screen. *Why indigo:* it is the violet end of the marketing site's
existing blue→violet gradient, so the two surfaces read as one product, and it is far enough
from both green and red that "pressable" is never confused with "verdict". *Why amber for
waiting:* the existing rule that only "your turn" pulls the eye is kept; amber is that state.

**Contrast is tested, not asserted.** `apps/web/test/design-tokens.test.ts` computes the WCAG
ratio of every text token on every surface the stylesheet sets it on, in both themes (all
≥ 4.5:1), and of verdict glyphs against the page and their own ink (≥ 3:1). It also fails on
any `var(--x)` that is not a defined token, on a hex colour outside the token blocks, and on
the two dark blocks drifting apart.

### Type

Inter Variable (self-hosted) for words, Geist Mono for machine identity.

| Token | Size | Used for |
| --- | --- | --- |
| `--text-2xs` | 11px | Labels in caps, metadata, hashes in strips |
| `--text-xs` | 12px | Secondary UI text, evidence lines |
| `--text-sm` | 13px | **UI base** |
| `--text-md` | 14px | Document prose, message text |
| `--text-lg` | 16px | Thread title, document h2 |
| `--text-xl` | 20px | Gate heading, document h1 |
| `--text-2xl` / `--text-3xl` | 24 / 32px | Big numbers (verified count, grounding rate), empty-state title |

Tracking −0.02em at 16px and up, −0.032em at 20px and up; +0.06em on small caps labels.
*Why 13px base:* dense tool UIs (Linear, Vercel dashboard) sit at 13–14px; the document pane
steps up to 14px because it is the one place people read continuous prose before binding
their name to it.

### Space, radius, motion

- **Space:** 4px grid — `--s-1` 4 · `--s-2` 8 · `--s-3` 12 · `--s-4` 16 · `--s-5` 20 · `--s-6` 24 ·
  `--s-8` 32 · `--s-10` 40 · `--s-12` 48. *Why:* Geist's rule that each step is clearly larger
  than the last keeps groups visibly grouped without borders.
- **Radius:** 4 (chips, hashes) · 6 (controls) · 8 (surfaces) · 12 (gate task panels, composer) ·
  full (status pills). *Why:* sharp enough to feel precise; the larger 12 marks the two
  surfaces that hold a whole unit of work.
- **Motion:** `--dur-fast` 120 ms (hover), `--dur` 180 ms (disclosures, drawer),
  `--dur-slow` 280 ms (pane arrival), one easing `cubic-bezier(0.2, 0.8, 0.2, 1)` (decelerate).

## Screens

### Thread rail
Dimmer than the canvas (`--bg-rail`), as in Linear's refresh. Thread states lost their pills:
each is now a quiet line with a 5px dot in its tone, and only "waiting on you" is coloured
text. *Why:* a column of twenty coloured pills is noise; the list is only ever scanned for one
question — what needs me — so only that answer is loud. The brand mark is drawn in CSS (two
bars: a proposal over a check) so it themes with the palette.

### Thread header and the stage strip (new)
The header keeps the three measured numbers (spend, calls, unverified-claim rate), now in mono,
and gains a **Gate n/m** counter that opens the gate record. Under it, the **stage strip**:
Context · Requirements · Design · Tasks · Implement · Verified, each done / current / upcoming /
skipped / failed. A done stage shows **"Approved by …" and the first 12 characters of the hash
the approval is bound to**. *Why:* that second line is the governance claim on screen at all
times — a stage is not done because a model said so, but because a named person signed
specific bytes. The current stage is amber when it waits on a person, indigo otherwise.
Connectors turn green as stages complete. In a narrow column (document open beside it) a
container query drops the second lines and keeps six nodes and names; the detail stays in each
link's accessible name. Stages with something behind them are links (documents, or the gate
record for Implement/Verified); the rest are plain text, so nothing links to an empty pane.

### Conversation
A timeline: one rule down the gutter, every item hangs a node on it — a filled square for you,
an indigo square for a document, a hollow dot for an agent state change, an indigo dot for a
human one, a green or amber disc for a decision, a square for implementation work. *Why:* the
thread is a sequence of state changes; a rule makes it read as one. Decisions are tinted green
(approve) or amber (changes requested) and always carry "bound to <hash>". Document cards keep
counts and the hash, with a solid "Review →" handoff, so approving still requires opening the
document. Implementation items link to the gate record.

### Document pane and decisions
Unchanged behaviour (decision only at the gate and only on the head version). Restyled:
14px reading text, a sunken hash row that copies the full hash, sticky table headers, the
decision controls as a segmented control above one primary button that says what it binds.

### Gate record (new) — `?doc=gate`
The demo screen. Sits where a document would, so the conversation that led to each task stays
beside the record of what code decided about it.

- **Headline:** "The model proposes. Code decides." and one paragraph on what the gate runs,
  worded conditionally ("where it is enabled") because fail-before and scope are recorded only
  when the backend ran them.
- **Three numbers:** Verified n/m · Gate runs · Failed a check.
- **One panel per task:** key, title, status badge (Verified / In progress / Not started /
  Blocked), the criteria it verifies and the commit it was claimed at.
- **Runs newest first**, the newest open, older ones collapsed but kept — including the failed
  ones, because the record is append-only and the refusals are the point. Each run's summary
  line says "All checks green", "Green · 2 not checked", "Passed with a warning · scope" or
  "Failed · <which checks>".
- **Three check rows per run**, each glyph + label + one sentence + evidence in mono:
  - *Tests at the commit* — "Tests passed at `<commit12>`" · command · exit code · duration.
  - *Fail-before proof* — green "The named tests failed before the change, so they test it";
    red "…already passed before the change, so they prove nothing"; grey "Not checked".
  - *Scope* — green "All n files changed stayed inside the task's scope"; amber "…outside,
    recorded but not refused" (warn mode); red "…outside, so the completion was refused";
    grey "Not checked".
- **Changed files** with A/M/D/R, in/out of scope and the reason; **Criterion → test**
  mapping; **output tails** (tests, and fail-before) collapsed in `<details>`.

*Why native `<details>`:* it renders on the server, works before hydration and without
JavaScript, and needs no focus management. *Why polling:* task completion arrives over MCP and
nothing on the page would otherwise hear of it; the pane re-reads the route every 5 s while
the spec is `READY_FOR_IMPLEMENTATION` or `IMPLEMENTING`, only while the tab is visible, and
keeps the last good record on screen (with an error note) if a refresh fails. *Why UTC
timestamps:* server and browser may be in different zones, and a locale-formatted time is a
hydration mismatch; UTC also matches the audit log.

**Data path.** The page renders the first paint from the same read model the route serves
(`getSpecGate`, parsed with `GetSpecGateResponseSchema`); the pane then polls
`GET /api/specs/:id/gate` through `components/workspace/gate-fetch.ts`, which parses every
answer with the same schema, turns error answers into `AgentForgeError` with the server's
code, and throws `ContractViolationError` on a 200 that does not match. The typed client in
`packages/contract` has no `getGate` method yet; adding one there would replace `gate-fetch.ts`.

### New spec (empty state)
A faint indigo wash behind a centred composer (12px radius, the one raised surface), example
requests as quiet buttons, and the first-run "How this works" steps as three numbered cards.

### Phone (below 54rem)
Kept: top bar, rail as a drawer that is `visibility: hidden` when closed, documents and the
gate record as sheets with a labelled "← Conversation", 44px touch targets, 16px form fields.
The timeline gutter narrows; the stage strip uses its compact form via the container query.

### Marketing site
Light touch only: the `:root` palette in `components/site/style.css` was retuned to the same
warm neutrals and indigo accent, and its green and amber were replaced with the workspace's
text-safe values (the old ones were 3.3:1 and 3.2:1 on white and are used as text). No copy or
claims were changed.

## Verification

- `npm run ci` (typecheck, lint, format, tests with coverage, `next build`) — see the commit
  message and report for the counts.
- `next start` against a seeded database plus four synthetic gate runs (tests failed; proof
  failed; all green; scope blocked), with every workspace URL fetched by `curl` and the
  rendered HTML read back: all returned 200 with the expected verdict sentences.
- **Not verified:** anything visual. No page was seen in a browser, so layout, spacing,
  the container-query behaviour, the drawer, dark mode and motion are untested by eye. Contrast
  is verified arithmetically from the tokens, not by an audit of rendered pages. The axe audit
  recorded in `CLAUDE.md` predates this redesign and should be re-run.
