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

## Second pass — screens the first pass did not reach

**Status:** branch `ui-polish-2`. Same caveat as the first pass: **not seen in a real
browser.** Verified by build, tests, and `curl` of every changed page against a seeded
database (`next start`, signed-in session).

The first pass set the system; this pass held every remaining screen to it and fixed what
the rewrite left behind. One line per decision.

### Workspace

- **Four classes with no rule** (`ans__error`, `composer__error`, `decide__error`,
  `msg--agent`) now have rules, and `apps/web/test/class-coverage.test.ts` fails the build
  on any class a workspace component uses that `workspace.css` does not define. *Why:* a
  class that matches nothing is valid HTML and CSS, so nothing else would ever catch it.
- **Composer says why it will not send.** Under the box: "n more characters to send",
  "Add the repository path to send", or "Enter to send · Shift+Enter for a new line", plus
  a character count. *Why:* a disabled button with no reason was the first screen's one
  silent failure. Screen readers get a coarser live line that changes only when the reason
  does, not on every keystroke.
- **Send button:** a drawn arrow instead of the `↑` character, a spinner while pending,
  and the accent kept while pending. *Why:* "accepted, on its way" and "cannot send" are
  different states and looked identical.
- **Example requests are labelled cards** ("GST e-invoice", "TDS deduction", "Hinglish
  request"), three across, text clamped to three lines. *Why:* three long sentences in a
  column could not be scanned; the label says what each one exercises.
- **Eyebrow on the empty screen:** "The model proposes. Code decides." with a two-bar mark
  (grey proposal, green check). *Why:* the product's rule should be on the first screen,
  and green there is a verdict, not decoration.
- **Decision controls carry their verdict as a dot** — green approve, amber request
  changes, red reject — hollow until chosen. *Why:* recording a decision is recording a
  verdict; only the chosen one is coloured, and the word carries the meaning alone.
- **The primary button says what it does** ("Approve this version") and the bound hash
  (first 12) sits under it as its description. *Why:* "bind to this hash" in the button
  named a hash the reader could not see; voice control needs a short name.
- **Sending a spec back is a plain button**; only approving gets the accent. *Why:* the
  accent marks the action the screen exists for, not every action.
- **Clarifying questions** are numbered, show "n of m answered · sent together", mark the
  chosen suggestion as pressed, and an unanswered question's node is amber. *Why:* the
  round submits as one, so progress through it should be visible; amber is "your turn".
- **Grounding** gains a verdict glyph, a verified/unverified bar, and a glyph on each failed
  claim. *Why:* principle 2 — every verdict has a shape and a word, not a coloured edge.
- **Changes view (new):** `?doc=<kind>&v=<n>&changes=1` shows the diff from the previous
  version, computed on the server with `lib/diff` (the diff route's function), with a
  Document / Changes switch in the pane head and a "What changed" link on every v2+ card.
  *Why:* a second version exists because someone asked for changes; rereading sixteen
  requirements to find two edits is how people approve what they did not check.
- **The diff is not green and red.** Added lines take the accent wash, removed lines are
  struck through in grey, and `+`/`−` plus `<ins>`/`<del>` carry it without colour.
  *Why:* green and red mean code passed or refused something; a model rewriting a
  sentence is neither.
- **Accent hover token** `--accent-hover` (both themes, contrast-tested against
  `--on-accent`). *Why:* accent buttons had no hover state at all.
- **Error, not-found, loading:** a mono status line ("404 · no such spec", "Display error
  · nothing was written") and a stage-strip bar in the skeleton. *Why:* the state is said
  before the headline, and the skeleton now matches the header it stands in for.
- **Phone:** suggested answers, versions, view switch, hash and card links get 36px
  targets; the diff drops its two line-number columns and keeps the sign. *Why:* 44px is
  for primary actions; these are secondary but should not be precision taps.
- **No change** to the live-run footer, the gate record or the stage strip: audited against
  this document and already consistent.

### Landing page

- **The hero's picture is the gate refusing**, not a dashboard: Claude Code calls
  `complete_task`, the tests pass, the fail-before proof fails, completion is refused.
  *Why:* every AI tool's hero is a dashboard; the moment this product owns is code saying
  no to an agent.
- **Its sentences are the workspace's own,** and `apps/web/test/hero.test.ts` computes them
  from `gate-model.ts` and fails if the hero drifts. *Why:* the picture is only honest
  while it is the product's actual output.
- **Nothing added to the copy.** Headline, lead, badge, chips and the marquee are
  unchanged; the dashboard's figures went with the dashboard. *Why:*
  `site-claims.test.ts` and the rule that the site claims only what the product backs.
- **The roaming cursor is gone** (its targets went with the dashboard) and the agent field
  is indigo and grey, never green. *Why:* stillness, and green is reserved for verified.
- **Chips keep their text and gain the workspace's tick and cross.** *Why:* the same
  verdict shapes on both surfaces.
- **The leftover blue ramp is mapped to indigo and warm neutrals** across both marketing
  stylesheets and both logos (gradient headline, progress bar, glow, dark cards,
  blue-grey borders). *Why:* the first pass retuned the tokens but not the literal colours
  written into rules, so the page still read blue.
- **Display and section headings at 600** with the workspace's tracking. *Why:* one type
  voice across both surfaces; 800 read as a different product.
- **Reduced motion unchanged:** the field, chips and scroll effects stay off.

### Not verified in this pass

Anything visual: no page was seen in a browser, so spacing, the hero composition at each
breakpoint, the changes view's density and dark mode are unchecked by eye. The axe audit
in `CLAUDE.md` predates both passes and should be re-run before the demo.

## Third pass — "a product, not a prototype"

**Status:** branch `ui-redesign-3`. Same caveat as before: **not seen in a real browser.**
Components were rendered to images with WeasyPrint (an HTML-to-PDF engine) and looked at;
WeasyPrint does not implement `place-items`, `auto-fit` grids, `background-clip: text`,
`clamp()` in every position, the `<dialog>` element's closed state, or absolutely
positioned children of a grid, so whole-page layout, the palette's open state, the drawer
and motion are unverified by eye. See [Verification](#third-pass-verification).

### References

| Reference | What was taken |
| --- | --- |
| Linear, UI refresh changelog (Mar 2026) — <https://linear.app/changelog/2026-03-12-ui-refresh> | Navigation dimmer than the work area; one consistent header across views. |
| Linear, "Behind the latest design refresh" — <https://linear.app/now/behind-the-latest-design-refresh> | Warmer greys, fewer borders; structure felt rather than drawn. |
| Vercel Geist typography — <https://vercel.com/geist/typography> | A heading scale used for numbers as well as titles; tabular figures for counts. |
| Vercel design system summary — <https://cdn.jsdelivr.net/npm/oh-my-opencode@4.18.2/dist/skills/frontend/references/design/vercel.md> | Shadow-as-border (a 1px ring in the shadow layer); tracking that tightens as size grows (−0.04 to −0.05em at display sizes); 600 weight for display. |
| Resend design notes — <https://resend.com/design.md> | Dark-first near-black canvas; colour reserved for state; restraint as the premium signal. |
| Supabase design summary — <https://cdn.jsdelivr.net/npm/oh-my-opencode@4.18.2/dist/skills/frontend/references/design/supabase.md> | Depth on dark from a border ladder, not shadows (shadows vanish on near-black). |
| Railway dashboard layout (Mar 2026) — <https://railway.com/changelog/2026-03-20-new-dashboard-layout.md> | A reorganised sidebar as the main lever for "easier to understand". |
| WAI-ARIA APG combobox pattern — <https://w3.org/WAI/ARIA/apg/patterns/combobox> | The palette: focus stays in the field, arrows move `aria-activedescendant`, grouped listbox. |
| Command palette write-up — <https://www.techinterview.org/post/3233475212/build-command-palette-cmd-k/?format=md> | Cmd/Ctrl-K, Escape, a polite result count, focus back to the opener. |
| Dribbble "AI agent dashboard" searches | As in the first pass, mostly glows and 3D cards; nothing taken. |

### Decisions, one line each

**System**

- **Geist and Geist Mono, self-hosted, replace Inter + Google-hosted Geist Mono.** One family drawn as a pair, so hashes share a baseline with the words beside them; and no font request leaves the app, so a demo on venue Wi-Fi paints in the right face.
- **`--display` and two new sizes (40, 52px), tracking −0.045em.** Titles and the numbers a panel should read from the back of the room; the scale stays 13px for UI.
- **Dark is near-black (`#09090b` canvas, `#060607` rail), light is crisper (`#fcfcfb`, ink `#0c0c0e`).** Higher contrast between canvas and panel reads as "finished"; both palettes still pass the token contrast test.
- **Accent moves to `#4f46e5` / `#8b85ff`.** A cleaner indigo with more headroom against white text; still far from green and red.
- **`--ring` and `--sheen` tokens.** Raised surfaces get a 1px ring in the shadow layer and, in dark, a 1px top highlight: depth without heavier borders.
- **`.ws a` became `.ws :where(a)`.** At two-class specificity it silently beat every component's own link colour; the New spec button's label was invisible. Found in a render, pinned by a test.

**Shell**

- **A 56px dock (home, overview, new spec, search, theme) beside a dimmer spec rail.** Places that are visited constantly become icons; each icon's name is real text shown on hover and focus and always read by a screen reader.
- **Rail renamed "Specs", with a count, an inverted New spec button and an accent bar on the open spec.** The list is scanned for one thing, so the open item needs a cue that is not only a faint background step.
- **Command palette on Cmd/Ctrl-K and `/`, built on the native modal `<dialog>`.** The browser makes the page inert (a real focus trap), Escape closes, and it sits in the top layer above the drawer; no dependency.
- **Palette lists only views that exist at the spec's state.** A command that opens an empty pane is a broken promise; other specs' documents appear only once something is typed.
- **Phone: the dock is gone; the top bar gains a 44px search button; the theme moves into the drawer.**

**Screens**

- **Spec header: 24px display title, figures at 20px separated by hairlines, a larger gate counter.** The measured numbers are the product's argument; they should be read, not decoded.
- **Header tools: Audit log, Trace, Download evidence.** The record of a spec is one click from the conversation, and the download is a plain `<a download>` so the browser saves the bytes the route signed.
- **Stage strip: 22px nodes, 13px names.** Same states and colours as the first pass, set large enough to read on a projector.
- **Gate record: 32px headline, 40px figures in a ringed row.** The screen that answers "isn't this just prompting" now looks like the most important screen.
- **Documents: display h1, and a hairline above each h2.** Long requirement sets break into scannable sections.
- **New spec: 52px question in display type, composer on the raised surface.**

**New views**

- **Overview at `/workspace` (new spec moved to `/workspace/new`).** The home answers "is anything waiting on me" first, then what the gate refused by check, then who signed off, then grounding and spend; every figure from `GET /api/overview`.
- **"By anything else: 0", with the reason under it.** The schema refuses a non-human approval, and the page says so rather than showing a lonely zero.
- **Refusals as bars scaled to the largest, red only above zero.** A zero is grey; the bar is the shape, the count is the fact.
- **Spec list with a six-segment stage bar.** Passed stages grey, current accent, a finished spec green: progress is not a verdict until the gate says so.
- **Audit log (`?doc=audit`) as a timeline with a computed headline.** "n approvals, all by people" is calculated from the entries and says otherwise if it is ever not true; "the log refuses edits" is the database trigger's guarantee.
- **Audit nodes: green tick for an approval, amber for a send-back, red for failure, otherwise a dot (filled for a person, hollow for a machine).** Only decisions are verdicts; the actor kind is a grey badge, the person's inverted so it stands out by weight, not hue.
- **Trace matrix (`?doc=trace`) read through its own route in-process.** The trace is computed in the route, so the page calls it with the reader's cookies and parses the answer with the contract: the page cannot drift from the API.
- **Gaps are dashed grey "Not covered" chips.** A gap means the chain has not reached that far, not that a check refused; only a blocking superseded term is red, and only a test that passed the gate is green.

**Landing page**

- **One closing block in `site.css` brings the site onto Geist, near-black ink, 600-weight display headings at −0.05em, 8px controls, hairline cards.** Last in the cascade, so it reads as one decision and needs no `!important`.
- **The tinted section gradients are cut to one glow over a fading 56px grid behind the hero.** Depth from type and the gate mock, not from colour.
- **No copy, claim or figure changed.** `site-claims.test.ts` and `hero.test.ts` still hold.

### Third pass verification

- `npm run ci`; new suites: `test/palette.test.ts` (commands, filtering, the dialog's ARIA structure), `test/records.test.ts` (audit and trace through their real routes with a real session), `test/shell.test.ts` (dock, rail, header links, the link-specificity fix), `test/overview.test.ts` (headline, tiles and refusals from an overview answer).
- **Seen as rendered images (WeasyPrint, both themes where noted):** the audit pane (light), the trace pane (light and dark), the gate pane, the spec header, the rail (dark), the landing hero copy and footer. Fixed from them: the link-colour specificity bug, the h2 rule leaking onto record and gate titles, the trace's rule keys drawn as inline-code chips, tool links wrapping.
- **Not seen:** the whole-page grid at any width, the open palette, the dock tooltips, the phone drawer, hover and focus states, motion, and the landing page below the hero.
